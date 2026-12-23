import type { FosayConfig } from '@fosay/sdk';
import type { Keypair } from '@stellar/stellar-sdk';
import type { xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';

import { decodeEvent } from '../indexer/decode';
import type { RawEvent } from '../indexer/decode';
import { submitAsKeeper } from './submit';
import {
  codeKey,
  codeKeysOf,
  dedupeKeys,
  extendOp,
  instanceKey,
  needsRenewal,
  walletFootprintKeys,
} from './ttl';

/**
 * A keeper pass that needs no database and no long-running server, so it can run from a
 * scheduled CI job. It renews the TTL of:
 *  - the FOSAY contracts (instances and code) and the canonical OZ verifiers and account code;
 *  - every wallet with an installed mandate: its instance, rule/signer/policy data, mandate and
 *    token balance, as the hosted keeper does.
 *
 * Wallets come from three places, merged: `known` (carried between runs by the caller),
 * mandate events still inside RPC retention, and `extra` (for example from an env variable).
 */

/** One wallet rule the keeper looks after (`ruleId` is the agent's `:pay` rule). */
export interface KeptRule {
  wallet: string;
  ruleId: number;
}

const ruleKey = (r: KeptRule) => `${r.wallet}:${r.ruleId}`;

/** Applies mandate install/uninstall events, in order, to the set of kept rules. */
export function applyMandateEvents(known: KeptRule[], events: ReturnType<typeof decodeEvent>[]): KeptRule[] {
  const m = new Map(known.map((r) => [ruleKey(r), r]));
  for (const e of events) {
    if (!e) continue;
    if (e.kind === 'mandate_installed') m.set(ruleKey(e), { wallet: e.wallet, ruleId: e.ruleId });
    if (e.kind === 'mandate_uninstalled') m.delete(ruleKey({ wallet: e.wallet, ruleId: e.ruleId }));
  }
  return [...m.values()].sort((a, b) => ruleKey(a).localeCompare(ruleKey(b)));
}

/** Parses `G…:1,C…:3` (wallet:payRule pairs, rule defaults to 1). Bad entries are skipped. */
export function parseWalletList(s: string | undefined): KeptRule[] {
  return (s ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((part) => {
      const [wallet = '', rule] = part.split(':');
      return { wallet, ruleId: rule === undefined ? 1 : Number(rule) };
    })
    .filter((r) => /^C[A-Z2-7]{55}$/.test(r.wallet) && Number.isInteger(r.ruleId) && r.ruleId > 0);
}

/** Mandate events from the policy contract still inside RPC retention (about 7 days). */
export async function recentMandateEvents(
  server: rpc.Server,
  cfg: FosayConfig,
  latest: number,
): Promise<ReturnType<typeof decodeEvent>[]> {
  const filters = [{ type: 'contract' as const, contractIds: [cfg.mandatePolicyId] }];
  const out: ReturnType<typeof decodeEvent>[] = [];
  let res = await server.getEvents({ startLedger: Math.max(1, latest - 120_000), filters, limit: 200 });
  for (let page = 0; page < 50; page++) {
    for (const e of res.events) {
      const raw: RawEvent = {
        id: e.id,
        ledger: e.ledger,
        ledgerClosedAt: e.ledgerClosedAt,
        txHash: e.txHash,
        contractId: e.contractId?.contractId() ?? '',
        topic: e.topic,
        value: e.value,
        ...(e.inSuccessfulContractCall === undefined
          ? {}
          : { inSuccessfulContractCall: e.inSuccessfulContractCall }),
      };
      out.push(decodeEvent(cfg, cfg.usdcId, raw));
    }
    if (res.events.length < 200) break;
    res = await server.getEvents({ cursor: res.cursor, filters, limit: 200 });
  }
  return out;
}

/** Ledger keys of the contracts every FOSAY wallet depends on. */
export function sharedKeys(cfg: FosayConfig, wasmHashes: string[]) {
  return dedupeKeys([
    instanceKey(cfg.mandatePolicyId),
    instanceKey(cfg.approvalsId),
    instanceKey(cfg.ed25519VerifierId),
    instanceKey(cfg.webauthnVerifierId),
    instanceKey(cfg.usdcId),
    codeKey(cfg.accountWasmHash),
    ...wasmHashes.map(codeKey),
  ]);
}

export interface StandaloneReport {
  rules: KeptRule[];
  renewed: number;
  txs: string[];
  errors: { wallet?: string; error: string }[];
}

/** Renews `keys` that are under the threshold, in batches the network accepts. */
async function renew(
  server: rpc.Server,
  cfg: FosayConfig,
  keypair: Keypair,
  keys: xdr.LedgerKey[],
  latest: number,
  report: StandaloneReport,
) {
  if (keys.length === 0) return;
  const first = await server.getLedgerEntries(...keys);
  const requested = new Set(keys.map((k) => k.toXDR('base64')));
  const codes = dedupeKeys(codeKeysOf(first.entries)).filter((c) => !requested.has(c.toXDR('base64')));
  const all = codes.length
    ? [...first.entries, ...(await server.getLedgerEntries(...codes)).entries]
    : first.entries;
  const due = needsRenewal(all, latest);
  for (let i = 0; i < due.length; i += 20) {
    const { op, sorobanData } = extendOp(due.slice(i, i + 20));
    const r = await submitAsKeeper(server, cfg, keypair, op, sorobanData);
    report.renewed += Math.min(20, due.length - i);
    report.txs.push(r.hash);
  }
}

export async function runStandaloneKeeper(opts: {
  server: rpc.Server;
  cfg: FosayConfig;
  keypair: Keypair;
  known: KeptRule[];
  extra?: KeptRule[];
  /** FOSAY contract code hashes (from the deployment record). */
  wasmHashes?: string[];
}): Promise<StandaloneReport> {
  const { server, cfg, keypair } = opts;
  const latest = (await server.getLatestLedger()).sequence;
  const events = await recentMandateEvents(server, cfg, latest);
  const rules = applyMandateEvents([...opts.known, ...(opts.extra ?? [])], events);
  const report: StandaloneReport = { rules, renewed: 0, txs: [], errors: [] };

  try {
    await renew(server, cfg, keypair, sharedKeys(cfg, opts.wasmHashes ?? []), latest, report);
  } catch (e) {
    report.errors.push({ error: e instanceof Error ? e.message : String(e) });
  }
  for (const r of rules) {
    try {
      // rule 0 is the owner rule; the agent's :ask rule is touched only by propose/cancel
      const keys = await walletFootprintKeys(server, cfg, r.wallet, [0, r.ruleId]);
      await renew(server, cfg, keypair, keys, latest, report);
    } catch (e) {
      report.errors.push({ wallet: r.wallet, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return report;
}
