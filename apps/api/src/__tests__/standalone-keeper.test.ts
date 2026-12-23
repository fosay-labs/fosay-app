import { TESTNET } from '@fosay/sdk';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { FosayEvent } from '../indexer/decode';
import { applyMandateEvents, parseWalletList, runStandaloneKeeper, sharedKeys } from '../keeper/standalone';

const contract = () => StrKey.encodeContract(Buffer.from(Keypair.random().rawPublicKey()));
const w1 = contract();
const w2 = contract();
const meta = { eventId: 'e', ledger: 1, closedAt: '', txHash: 't' };
const installed = (wallet: string, ruleId: number) =>
  ({
    ...meta,
    kind: 'mandate_installed',
    wallet,
    ruleId,
    token: TESTNET.usdcId,
    budget: 1n,
    periodLedgers: 8,
    maxPerTx: 1n,
    recipients: [],
    mandateHash: '00',
  }) as FosayEvent;
const uninstalled = (wallet: string, ruleId: number) =>
  ({ ...meta, kind: 'mandate_uninstalled', wallet, ruleId }) as FosayEvent;

describe('standalone keeper', () => {
  it('merges known rules with install and uninstall events, in order', () => {
    const rules = applyMandateEvents(
      [{ wallet: w1, ruleId: 1 }],
      [installed(w2, 1), uninstalled(w1, 1), installed(w2, 1), null],
    );
    expect(rules).toEqual([{ wallet: w2, ruleId: 1 }]);
  });

  it('parses wallet:rule lists and skips anything that is not a contract wallet', () => {
    expect(parseWalletList(`${w1}:2, ${w2} GABC:1 nonsense ${w1}:0`)).toEqual([
      { wallet: w1, ruleId: 2 },
      { wallet: w2, ruleId: 1 },
    ]);
    expect(parseWalletList(undefined)).toEqual([]);
  });

  it('always covers the FOSAY and OZ contracts, de-duplicated', () => {
    const keys = sharedKeys(TESTNET, ['ab'.repeat(32), 'ab'.repeat(32)]);
    expect(keys).toHaveLength(7); // 5 instances + OZ account code + one FOSAY code hash
  });

  it('records a failing wallet and still finishes the pass', async () => {
    const server = {
      getLatestLedger: vi.fn().mockResolvedValue({ sequence: 1_000_000 }),
      getEvents: vi.fn().mockResolvedValue({ events: [], cursor: '' }),
      getLedgerEntries: vi.fn().mockResolvedValue({ entries: [], latestLedger: 1_000_000 }),
      simulateTransaction: vi.fn().mockRejectedValue(new Error('rpc down')),
    } as unknown as rpc.Server;
    const report = await runStandaloneKeeper({
      server,
      cfg: TESTNET,
      keypair: Keypair.random(),
      known: [{ wallet: w1, ruleId: 1 }],
    });
    expect(report.rules).toEqual([{ wallet: w1, ruleId: 1 }]);
    expect(report.renewed).toBe(0);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.wallet).toBe(w1);
  });
});
