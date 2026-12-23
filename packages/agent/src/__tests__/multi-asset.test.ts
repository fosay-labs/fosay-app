import { FosayClient, TESTNET } from '@fosay/sdk';
import type { Mandate } from '@fosay/sdk';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import { FosayAgent } from '../agent';
import { loadIdentity, parseAssetRules } from '../runtime';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 3));
const EURC = StrKey.encodeContract(Buffer.alloc(32, 0xe0));
const payTo = Keypair.random().publicKey();

const mandate = (token: string, budget: bigint, patch: Partial<Mandate> = {}): Mandate => ({
  token,
  budget,
  periodLedgers: 17_280,
  maxPerTx: budget / 2n,
  recipients: [],
  mandateHash: (token === EURC ? 'ee' : 'aa').repeat(32),
  paused: false,
  ...patch,
});

function makeAgent(byRule: Record<number, Mandate>) {
  const client = Object.assign(new FosayClient(TESTNET, {} as rpc.Server), {
    getMandate: vi.fn(async (_w: string, rule: number) => {
      const m = byRule[rule];
      if (!m) throw new Error(`no rule ${rule}`);
      return m;
    }),
    remainingBudget: vi.fn(async (_w: string, rule: number) => (byRule[rule]?.budget ?? 0n) - 1n),
    tokenBalance: vi.fn(async (_o: string, token?: string) => (token === EURC ? 70n : 90n)),
    pendingCount: vi.fn(async () => 0),
  });
  const identity = { wallet, payRule: 1, askRule: 2, assets: [{ token: EURC, payRule: 3 }] };
  return new FosayAgent({ cfg: TESTNET, identity, secret: Keypair.random().secret(), client });
}

describe('agent budgets in more than one asset', () => {
  it('reports every asset, USDC first, each from its own rule', async () => {
    const agent = makeAgent({ 1: mandate(TESTNET.usdcId, 50n), 3: mandate(EURC, 20n) });
    const s = await agent.status();
    expect(s.remaining).toBe(49n);
    expect(s.assets).toEqual([
      expect.objectContaining({
        token: TESTNET.usdcId,
        payRule: 1,
        budget: 50n,
        remaining: 49n,
        balance: 90n,
      }),
      expect.objectContaining({ token: EURC, payRule: 3, budget: 20n, remaining: 19n, balance: 70n }),
    ]);
  });

  it('refuses a status where a rule points at the wrong token', async () => {
    const agent = makeAgent({ 1: mandate(TESTNET.usdcId, 50n), 3: mandate(TESTNET.usdcId, 20n) });
    await expect(agent.status()).rejects.toThrow(/rule 3 is for/);
  });

  it('opens an approval request in EURC with the EURC mandate hash', async () => {
    const agent = makeAgent({ 1: mandate(TESTNET.usdcId, 50n), 3: mandate(EURC, 20n) });
    const proposeInvoke = vi.spyOn(agent.client, 'proposeInvoke');
    const submit = vi
      .spyOn(agent as unknown as { submitSigned: () => Promise<unknown> }, 'submitSigned')
      .mockResolvedValue({ hash: 'ab', returnValue: 5n });
    const r = await agent.propose({ token: EURC, to: payTo, amount: 30n, memo: 'eu data' });
    expect(r).toEqual({ intentId: 5n, hash: 'ab' });
    expect(submit).toHaveBeenCalledOnce();
    expect(proposeInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ token: EURC, mandateHash: Buffer.from('ee'.repeat(32), 'hex') }),
    );
    await expect(
      agent.propose({ token: StrKey.encodeContract(Buffer.alloc(32, 1)), to: payTo, amount: 1n, memo: 'x' }),
    ).rejects.toThrow(/no budget/);
  });
});

describe('FOSAY_ASSET_RULES', () => {
  it('parses token:rule pairs and rejects bad ones', () => {
    expect(parseAssetRules(` ${EURC}:3 `)).toEqual([{ token: EURC, payRule: 3 }]);
    expect(parseAssetRules('')).toBeUndefined();
    expect(() => parseAssetRules('GABC:3')).toThrow(/not <token/);
    expect(() => parseAssetRules(`${EURC}:x`)).toThrow(/not <token/);
    expect(() => parseAssetRules(`${EURC}:3,${EURC}:4`)).toThrow(/twice/);
  });

  it('adds the extra rules to an env identity', () => {
    expect(
      loadIdentity({
        FOSAY_WALLET: wallet,
        FOSAY_PAY_RULE_ID: '1',
        FOSAY_ASK_RULE_ID: '2',
        FOSAY_ASSET_RULES: `${EURC}:3`,
      }),
    ).toEqual({ wallet, payRule: 1, askRule: 2, assets: [{ token: EURC, payRule: 3 }] });
  });
});
