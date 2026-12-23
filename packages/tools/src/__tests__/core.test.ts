import { describe, expect, it } from 'vitest';

import { fosayTools, runFosayTool } from '../core';
import { NAMES, fakeAgent, payTo } from './fake';

const byName = (name: string) => {
  const t = fosayTools(fakeAgent()).find((x) => x.name === name);
  if (!t) throw new Error(name);
  return t;
};

describe('shared FOSAY tool definitions', () => {
  it('defines the five wallet tools with descriptions', () => {
    const tools = fosayTools(fakeAgent());
    expect(tools.map((t) => t.name).sort()).toEqual(NAMES);
    for (const t of tools) expect(t.description.length).toBeGreaterThan(20);
  });

  it('returns JSON-safe data and never the agent key', async () => {
    const r = await runFosayTool(byName('fosay_wallet_status'), {});
    expect(r.ok).toBe(true);
    expect(r.data).toMatchObject({ remainingBudget: { usdc: '3', baseUnits: '30000000' } });
    expect(JSON.stringify(r.data)).not.toMatch(/agentPublicKey|secret/);
  });

  it('turns bad input and contract errors into { error, message }', async () => {
    const bad = await runFosayTool(byName('fosay_request_approval'), { to: 'nope', amount: '1', memo: 'x' });
    expect(bad).toMatchObject({ ok: false, data: { error: 'INVALID_INPUT' } });
    const badAmount = await runFosayTool(byName('fosay_request_approval'), {
      to: payTo,
      amount: '-1',
      memo: 'x',
    });
    expect(badAmount).toMatchObject({ ok: false, data: { error: 'INVALID_INPUT' } });
    const missing = await runFosayTool(byName('fosay_approval_status'), { requestId: '404' });
    expect(missing).toMatchObject({ ok: false, data: { error: 'NotFound' } });
  });
});
