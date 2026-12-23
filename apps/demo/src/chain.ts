/**
 * Small testnet helpers for the live demo: funded accounts, source-account transactions,
 * and owner-signed contract calls. The owner signs with an Ed25519 key that stands in for
 * the passkey the web app uses; both are external signers of the same OZ smart account.
 */
import {
  addressAuthEntries,
  addressCredentials,
  hostFunction,
  isAddressCredentials,
  simulate,
} from '@fosay/sdk';
import type { FosayConfig } from '@fosay/sdk';
import {
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { KNOWN_AUTH_DIGEST_SCHEMES, computeEntryAuthDigest } from 'smart-account-kit';

export const UNIT = 10_000_000n;

export async function friendbot(pub: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org?addr=${pub}`);
  if (!r.ok) throw new Error(`friendbot ${r.status} for ${pub}`);
}

export interface SentTx {
  hash: string;
  fee: number;
  returnValue: unknown;
}

type AuthSigner = (
  entry: xdr.SorobanAuthorizationEntry,
  expiration: number,
) => Promise<xdr.SorobanAuthorizationEntry>;

/**
 * Sends one operation from `source`. For a Soroban op, address auth entries are signed by
 * `signAuth` (when given), the transaction is re-simulated with them and then submitted.
 */
export async function send(
  server: rpc.Server,
  cfg: Pick<FosayConfig, 'networkPassphrase'>,
  source: Keypair,
  op: xdr.Operation,
  signAuth?: AuthSigner,
): Promise<SentTx> {
  const build = async (o: xdr.Operation) =>
    new TransactionBuilder(await server.getAccount(source.publicKey()), {
      fee: '1000',
      networkPassphrase: cfg.networkPassphrase,
    })
      .addOperation(o)
      .setTimeout(120)
      .build();
  let tx = await build(op);
  const soroban = op.body.type === 'invokeHostFunction';
  if (soroban) {
    let sim = await simulate(server, tx);
    const entries = sim.result?.auth ?? [];
    if (signAuth && addressAuthEntries(sim).length === 0)
      throw new Error('expected an address auth entry to sign, simulation returned none');
    if (signAuth) {
      const exp = (await server.getLatestLedger()).sequence + 60;
      const signed = await Promise.all(
        entries.map((e) => (isAddressCredentials(e.credentials) ? signAuth(e, exp) : e)),
      );
      tx = await build(Operation.invokeHostFunction({ func: hostFunction(tx), auth: signed }));
      sim = await simulate(server, tx);
    }
    tx = rpc.assembleTransaction(tx, sim).build();
  }
  tx.sign(source);
  const sent = await server.sendTransaction(tx);
  if (sent.status === 'ERROR')
    throw new Error(`send failed: ${JSON.stringify(sent.errorResult ?? sent.status)}`);
  const res = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (res.status !== 'SUCCESS') throw new Error(`tx ${sent.hash} ${res.status}: ${failureDetail(res)}`);
  return {
    hash: sent.hash,
    fee: Number(res.resultXdr.feeCharged),
    returnValue: soroban && res.returnValue ? scValToNative(res.returnValue) : undefined,
  };
}

/** Contract errors and the last diagnostic messages of a failed transaction, for the log. */
export function failureDetail(res: rpc.Api.GetTransactionResponse): string {
  const events = 'diagnosticEventsXdr' in res ? (res.diagnosticEventsXdr ?? []) : [];
  const text = events
    .map((e) => {
      const body = e.event.body;
      if (body.type !== 'v0') return '';
      const parts = [...body.v0.topics, body.v0.data].map((v) => {
        try {
          return JSON.stringify(scValToNative(v), (_k, x: unknown) =>
            typeof x === 'bigint' ? String(x) : x,
          );
        } catch {
          return v.type;
        }
      });
      return parts.join(' ');
    })
    .filter((t) => /error|fail|panic|budget|exceed/i.test(t))
    .slice(-6);
  return text.length ? text.join(' | ') : 'no diagnostic events';
}

/**
 * Signs a wallet's auth entry as the owner, under the given context rule ids. It builds the
 * OZ AuthPayload itself from smart-account-kit's digest, because the kit's generic signer
 * refuses admin calls on the account (such as `add_context_rule`), which the owner must sign.
 */
export function ownerSigner(cfg: FosayConfig, owner: Keypair, contextRuleIds: number[]): AuthSigner {
  const scheme = KNOWN_AUTH_DIGEST_SCHEMES[cfg.accountWasmHash];
  if (!scheme) throw new Error(`no auth digest scheme for account wasm ${cfg.accountWasmHash}`);
  return (entry, expiration) => {
    const creds = addressCredentials(entry.credentials);
    if (!creds) return Promise.resolve(entry);
    const { authDigest } = computeEntryAuthDigest(
      cfg.networkPassphrase,
      entry,
      expiration,
      contextRuleIds,
      scheme,
    );
    const payload = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('context_rule_ids'),
        val: xdr.ScVal.scvVec(contextRuleIds.map((id) => xdr.ScVal.scvU32(id))),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signers'),
        val: xdr.ScVal.scvMap([
          new xdr.ScMapEntry({
            key: externalSigner(cfg.ed25519VerifierId, owner),
            val: xdr.ScVal.scvBytes(Buffer.from(owner.sign(authDigest))),
          }),
        ]),
      }),
    ]);
    return Promise.resolve(
      new xdr.SorobanAuthorizationEntry({
        credentials: (entry.credentials.type === 'sorobanCredentialsAddressV2'
          ? xdr.SorobanCredentials.sorobanCredentialsAddressV2
          : xdr.SorobanCredentials.sorobanCredentialsAddress)(
          new xdr.SorobanAddressCredentials({
            address: creds.address,
            nonce: creds.nonce,
            signatureExpirationLedger: expiration,
            signature: payload,
          }),
        ),
        rootInvocation: entry.rootInvocation,
      }),
    );
  };
}

// ---- ScVal helpers for OZ smart-account calls ----
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
export const addr = (a: string) => new Address(a).toScVal();
export const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' });
/** OZ `Signer::External(verifier, key)` for an Ed25519 public key. */
export const externalSigner = (verifier: string, kp: Keypair) =>
  xdr.ScVal.scvVec([sym('External'), addr(verifier), xdr.ScVal.scvBytes(Buffer.from(kp.rawPublicKey()))]);
/** OZ `ContextRuleType::CallContract(contract)`. */
export const callContract = (c: string) => xdr.ScVal.scvVec([sym('CallContract'), addr(c)]);

/**
 * Extends the TTL of every ledger entry a simulated transaction touches, as the keeper does,
 * so the next agent payment runs in the cheap steady state the x402 fee ceiling allows.
 */
export async function extendFootprintOf(
  server: rpc.Server,
  cfg: Pick<FosayConfig, 'networkPassphrase'>,
  source: Keypair,
  simulated: rpc.Api.SimulateTransactionSuccessResponse,
  extendToLedgers: number,
): Promise<SentTx> {
  const fp = simulated.transactionData.build().resources.footprint;
  // Only contract data and code carry a TTL; accounts and trustlines never expire.
  const keys = [...fp.readOnly, ...fp.readWrite].filter((k) => {
    const t: string = k.type;
    return t === 'contractData' || t === 'contractCode';
  });
  const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
    fee: '1000',
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: extendToLedgers }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(source);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === 'ERROR') throw new Error('extend failed');
  const res = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (res.status !== 'SUCCESS') throw new Error(`extend tx ${sent.hash} ${res.status}`);
  return { hash: sent.hash, fee: Number(res.resultXdr.feeCharged), returnValue: keys.length };
}

export const randomKeys = <const T extends readonly string[]>(names: T) =>
  Object.fromEntries(names.map((n) => [n, Keypair.random()])) as Record<T[number], Keypair>;
