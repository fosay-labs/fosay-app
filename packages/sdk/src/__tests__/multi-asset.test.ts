import { Address, Keypair, SorobanDataBuilder, StrKey, Transaction, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import { AgentSigner, agentAssets, classifyAgentEntry, payRuleFor } from '../auth';
import type { FosayClient, Mandate } from '../clients';
import { FosayClient as RealClient } from '../clients';
import { TESTNET } from '../config';
import { decodePairing, encodePairing } from '../pairing';
import { FosayExactStellarScheme } from '../x402/scheme';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 5));
const EURC = StrKey.encodeContract(Buffer.alloc(32, 0xe0));
const XLM = StrKey.encodeContract(Buffer.alloc(32, 0xe1));
const UNKNOWN = StrKey.encodeContract(Buffer.alloc(32, 0xe2));
const payTo = Keypair.random().publicKey();
const agent = Keypair.random();
const id = {
  wallet,
  payRule: 1,
  askRule: 2,
  assets: [
    { token: EURC, payRule: 3 },
    { token: XLM, payRule: 4 },
  ],
};

function transferEntry(token: string, amount: bigint, from = wallet): xdr.SorobanAuthorizationEntry {
  const spec = new RealClient(TESTNET, {} as rpc.Server).transferInvoke(from, payTo, amount, token);
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(from).toScAddress(),
        nonce: xdr.Int64.fromString('9'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(spec.contract).toScAddress(),
          functionName: spec.fn,
          args: spec.args,
        }),
      ),
      subInvocations: [],
    }),
  });
}

/** The contract a one-operation invoke transaction calls. */
function calledContract(tx: Transaction): string {
  const env = tx.toEnvelope();
  if (env.type !== 'envelopeTypeTx') throw new Error('expected a v1 envelope');
  const body = env.v1.tx.operations[0]!.body;
  if (body.type !== 'invokeHostFunction') throw new Error('expected invokeHostFunction');
  const hf = body.invokeHostFunctionOp.hostFunction;
  if (hf.type !== 'hostFunctionTypeInvokeContract') throw new Error('expected invokeContract');
  return Address.fromScAddress(hf.invokeContract.contractAddress).toString();
}

const mandate = (token: string, patch: Partial<Mandate> = {}): Mandate => ({
  token,
  budget: 50_000_000n,
  periodLedgers: 17_280,
  maxPerTx: 20_000_000n,
  recipients: [],
  mandateHash: '00'.repeat(32),
  paused: false,
  ...patch,
});

function setup(byRule: Record<number, Mandate>, remaining = 50_000_000n, amount = 10_000_000n) {
  const server = {
    simulateTransaction: vi.fn(async (tx: Transaction) => {
      const token = calledContract(tx);
      return {
        _parsed: true,
        id: '1',
        latestLedger: 1_000,
        events: [],
        minResourceFee: '100',
        transactionData: new SorobanDataBuilder(),
        result: { auth: [transferEntry(token, amount)], retval: xdr.ScVal.scvVoid() },
      };
    }),
    getLatestLedger: async () => ({ sequence: 1_000 }),
  } as unknown as rpc.Server;
  const real = new RealClient(TESTNET, server);
  const getMandate = vi.fn(async (_w: string, rule: number) => {
    const m = byRule[rule];
    if (!m) throw new Error(`no rule ${rule}`);
    return m;
  });
  const client = {
    cfg: TESTNET,
    server,
    getMandate,
    remainingBudget: vi.fn(async () => remaining),
    transferInvoke: real.transferInvoke.bind(real),
  } as unknown as FosayClient;
  const scheme = new FosayExactStellarScheme(client, new AgentSigner(TESTNET, id, agent.secret()));
  return { scheme, getMandate, server };
}

const req = (asset: string, amount: bigint) => ({
  scheme: 'exact',
  network: 'stellar:testnet' as const,
  asset,
  amount: amount.toString(),
  payTo,
  maxTimeoutSeconds: 120,
  extra: { areFeesSponsored: true },
});

describe('budgets in more than one asset', () => {
  it('finds the pay rule for each asset, USDC first', () => {
    expect(payRuleFor(TESTNET, id, TESTNET.usdcId)).toBe(1);
    expect(payRuleFor(TESTNET, id, EURC)).toBe(3);
    expect(payRuleFor(TESTNET, id, XLM)).toBe(4);
    expect(payRuleFor(TESTNET, id, UNKNOWN)).toBeUndefined();
    expect(agentAssets(TESTNET, id).map((a) => a.payRule)).toEqual([1, 3, 4]);
    expect(agentAssets(TESTNET, { wallet, payRule: 1, askRule: 2 })).toEqual([
      { token: TESTNET.usdcId, payRule: 1 },
    ]);
  });

  it('signs a transfer only under the rule for its own asset', () => {
    expect(classifyAgentEntry(TESTNET, id, transferEntry(EURC, 1n))).toEqual({
      action: 'transfer',
      contextRuleIds: [3],
    });
    expect(classifyAgentEntry(TESTNET, id, transferEntry(TESTNET.usdcId, 1n)).contextRuleIds).toEqual([1]);
    expect(() => classifyAgentEntry(TESTNET, id, transferEntry(UNKNOWN, 1n))).toThrow(/refuses/);
    // another wallet's EURC is still refused
    const other = StrKey.encodeContract(Buffer.alloc(32, 9));
    expect(() => classifyAgentEntry(TESTNET, id, transferEntry(EURC, 1n, other))).toThrow(/refuses/);
  });

  it('pays an x402 request in EURC from the EURC rule and its own budget', async () => {
    const { scheme, getMandate } = setup({ 1: mandate(TESTNET.usdcId), 3: mandate(EURC) });
    const r = await scheme.createPaymentPayload(2, req(EURC, 10_000_000n));
    expect(getMandate).toHaveBeenCalledWith(wallet, 3);
    const tx = new Transaction(r.payload['transaction'] as string, TESTNET.networkPassphrase);
    expect(calledContract(tx)).toBe(EURC);
  });

  it('asks for approval in the asset that was asked for', async () => {
    const { scheme } = setup({ 3: mandate(EURC, { maxPerTx: 1_000_000n }) });
    await expect(scheme.createPaymentPayload(2, req(EURC, 10_000_000n))).rejects.toMatchObject({
      code: 'NEEDS_APPROVAL',
      details: { asset: EURC, reason: 'over_per_tx_cap' },
    });
  });

  it('refuses assets with no budget and a rule that points at another token', async () => {
    const { scheme } = setup({ 1: mandate(TESTNET.usdcId), 3: mandate(XLM) });
    await expect(scheme.createPaymentPayload(2, req(UNKNOWN, 1n))).rejects.toThrow(/no budget/);
    await expect(scheme.createPaymentPayload(2, req(EURC, 1n))).rejects.toThrow(/rule 3 is for/);
  });

  it('carries the extra rules in the pairing code', () => {
    const p = {
      v: 1 as const,
      network: 'testnet' as const,
      wallet,
      payRule: 1,
      askRule: 2,
      agentPublicKey: 'ab'.repeat(32),
      assets: id.assets,
    };
    expect(decodePairing(encodePairing(p))).toEqual(p);
    expect(() => encodePairing({ ...p, assets: [id.assets[0]!, { token: EURC, payRule: 9 }] })).toThrow();
    expect(() => encodePairing({ ...p, assets: [{ token: 'GABC', payRule: 3 }] })).toThrow();
  });
});
