import { Address, scValToNative } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners } from 'smart-account-kit';

import type { FosayConfig } from './config';
import { addressCredentials } from './credentials';
import { FosayError } from './errors';

/** A `:pay` rule for one more asset: its token contract and the rule's id. */
export interface AssetRule {
  token: string;
  payRule: number;
}

/** Which wallet and rules an agent acts through. */
export interface AgentIdentity {
  wallet: string;
  /** The `:pay` rule for the configured USDC token (`cfg.usdcId`). */
  payRule: number;
  askRule: number;
  /**
   * `:pay` rules for other assets (EURC, XLM, …), one per token, each with its own
   * mandate. The contracts need nothing more: SPEC §2 "More than one asset".
   */
  assets?: AssetRule[];
}

/** The `:pay` rule that covers `token` for this agent, or `undefined` if none does. */
export function payRuleFor(
  cfg: Pick<FosayConfig, 'usdcId'>,
  id: AgentIdentity,
  token: string,
): number | undefined {
  if (token === cfg.usdcId) return id.payRule;
  return id.assets?.find((a) => a.token === token)?.payRule;
}

/** Every token the agent has a budget in, USDC first. */
export function agentAssets(cfg: Pick<FosayConfig, 'usdcId'>, id: AgentIdentity): AssetRule[] {
  const extra = (id.assets ?? []).filter((a) => a.token !== cfg.usdcId);
  return [{ token: cfg.usdcId, payRule: id.payRule }, ...extra];
}

export type AgentAction = 'transfer' | 'propose' | 'cancel';

/**
 * Decides whether the agent may sign `entry`, and under which rule. The agent signs
 * only: `<token>.transfer(wallet, …)` for a token it has a `:pay` rule for → `[that rule]`, `approvals.propose(wallet, …)` and
 * `approvals.cancel(id)` → `[askRule]`, each with no sub-invocations, for its own wallet.
 * Anything else throws `REFUSED_ENTRY`.
 */
export function classifyAgentEntry(
  cfg: Pick<FosayConfig, 'usdcId' | 'approvalsId'>,
  id: AgentIdentity,
  entry: xdr.SorobanAuthorizationEntry,
): { action: AgentAction; contextRuleIds: number[] } {
  const refuse = (why: string): never => {
    throw new FosayError('REFUSED_ENTRY', `agent refuses to sign: ${why}`);
  };
  const creds = addressCredentials(entry.credentials);
  if (!creds) return refuse('not an address credential');
  const signer = Address.fromScAddress(creds.address).toString();
  if (signer !== id.wallet) refuse(`credential is for ${signer}, not the agent's wallet`);

  const root = entry.rootInvocation;
  if (root.subInvocations.length > 0) refuse('entry has sub-invocations');
  const fn = root.function;
  if (fn.type !== 'sorobanAuthorizedFunctionTypeContractFn') return refuse('not a contract call');
  const call = fn.contractFn;
  const contract = Address.fromScAddress(call.contractAddress).toString();
  const name = call.functionName.toString();
  const args = call.args;
  const firstArg = args[0] ? String(scValToNative(args[0])) : undefined;

  const payRule = payRuleFor(cfg, id, contract);
  if (payRule !== undefined && name === 'transfer' && args.length === 3 && firstArg === id.wallet) {
    return { action: 'transfer', contextRuleIds: [payRule] };
  }
  if (contract === cfg.approvalsId && name === 'propose' && firstArg === id.wallet) {
    return { action: 'propose', contextRuleIds: [id.askRule] };
  }
  if (contract === cfg.approvalsId && name === 'cancel' && args.length === 1) {
    return { action: 'cancel', contextRuleIds: [id.askRule] };
  }
  return refuse(`${name} on ${contract} is not an agent action`);
}

/**
 * Signs FOSAY agent auth entries with the agent's Ed25519 key through smart-account-kit
 * (`signAuthEntryWithSigners`, preimage-v1 digest for the canonical OZ v0.8.0 account).
 * The secret stays inside the kit's signer; it is never logged or returned.
 */
export class AgentSigner {
  private readonly signer: Ed25519Signer;

  constructor(
    private readonly cfg: Pick<
      FosayConfig,
      'usdcId' | 'approvalsId' | 'ed25519VerifierId' | 'accountWasmHash' | 'networkPassphrase'
    >,
    readonly identity: AgentIdentity,
    secret: string,
  ) {
    try {
      this.signer = Ed25519Signer.fromSecret(secret, cfg.ed25519VerifierId);
    } catch {
      throw new FosayError('INVALID_INPUT', 'agent secret is not a valid Stellar secret key');
    }
  }

  /** Raw 32-byte Ed25519 public key (what the owner registers as the agent signer). */
  get publicKey(): Buffer {
    return this.signer.publicKey;
  }

  get publicKeyHex(): string {
    return this.signer.publicKey.toString('hex');
  }

  async sign(
    entry: xdr.SorobanAuthorizationEntry,
    expiration: number,
  ): Promise<xdr.SorobanAuthorizationEntry> {
    const { contextRuleIds } = classifyAgentEntry(this.cfg, this.identity, entry);
    const scheme = KNOWN_AUTH_DIGEST_SCHEMES[this.cfg.accountWasmHash];
    if (!scheme)
      throw new FosayError('INVALID_INPUT', `unknown account wasm hash ${this.cfg.accountWasmHash}`);
    return signAuthEntryWithSigners(entry, [this.signer], {
      networkPassphrase: this.cfg.networkPassphrase,
      authDigestScheme: scheme,
      contextRuleIds,
      expiration,
    });
  }
}
