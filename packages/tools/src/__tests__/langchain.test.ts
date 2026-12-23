import { ToolMessage } from '@langchain/core/messages';
import { describe, expect, it } from 'vitest';

import { fosayLangChainTools } from '../langchain';
import { NAMES, fakeAgent, paidFetch } from './fake';

describe('LangChain adapter', () => {
  it('exposes the five tools', () => {
    expect(
      fosayLangChainTools(fakeAgent())
        .map((t) => t.name)
        .sort(),
    ).toEqual(NAMES);
  });

  it('answers a model tool call with a ToolMessage holding the JSON result', async () => {
    const fetchPaid = paidFetch();
    const fetchTool = fosayLangChainTools(fakeAgent(), { fetchPaid }).find(
      (t) => t.name === 'fosay_fetch_paid',
    );
    const msg: unknown = await fetchTool?.invoke({
      type: 'tool_call',
      id: 'c1',
      name: 'fosay_fetch_paid',
      args: { url: 'https://api.example.com/report' },
    });
    expect(msg).toBeInstanceOf(ToolMessage);
    const m = msg as ToolMessage;
    expect(m.tool_call_id).toBe('c1');
    expect(JSON.parse(String(m.content))).toMatchObject({ outcome: 'paid', transaction: 'f00d' });
  });

  it('returns { error } in the tool output', async () => {
    const statusTool = fosayLangChainTools(fakeAgent()).find((t) => t.name === 'fosay_approval_status');
    const out: unknown = await statusTool?.invoke({ requestId: '404' });
    expect(JSON.parse(String(out))).toMatchObject({ error: 'NotFound' });
  });
});
