import { Agent, RunContext, Usage, run } from '@openai/agents';
import type { Model, ModelRequest, ModelResponse } from '@openai/agents';
import { describe, expect, it, vi } from 'vitest';

import { fosayOpenAIAgentTools } from '../openai-agents';
import { NAMES, fakeAgent, payTo } from './fake';

describe('OpenAI Agents SDK adapter', () => {
  it('exposes the five tools with strict schemas that list every field', () => {
    const tools = fosayOpenAIAgentTools(fakeAgent());
    expect(tools.map((t) => t.name).sort()).toEqual(NAMES);
    const ask = tools.find((t) => t.name === 'fosay_request_approval');
    expect(ask?.strict).toBe(true);
    const params = ask?.parameters as { required: string[]; properties: Record<string, unknown> };
    expect(params.required.sort()).toEqual(['amount', 'memo', 'to', 'ttlHours']);
  });

  it('treats null optional inputs as not given', async () => {
    const wallet = fakeAgent();
    const ask = fosayOpenAIAgentTools(wallet).find((t) => t.name === 'fosay_request_approval');
    const out = await ask?.invoke(
      new RunContext(),
      JSON.stringify({ to: payTo, amount: '2.5', memo: 'dataset', ttlHours: null }),
    );
    expect(JSON.parse(String(out))).toMatchObject({ requestId: '7' });
    expect(wallet.propose).toHaveBeenCalledWith(expect.objectContaining({ ttlLedgers: 24 * 720 }));
  });

  it('is called by a real Agent run', async () => {
    const calls: ModelRequest[] = [];
    const responses: ModelResponse[] = [
      {
        usage: new Usage(),
        output: [
          {
            type: 'function_call',
            callId: 'c1',
            name: 'fosay_wallet_status',
            arguments: '{}',
            status: 'completed',
          },
        ],
      },
      {
        usage: new Usage(),
        output: [
          {
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'You have 3 USDC left.' }],
          },
        ],
      },
    ];
    const model: Model = {
      getResponse: vi.fn(async (req: ModelRequest) => {
        calls.push(req);
        const next = responses.shift();
        if (!next) throw new Error('no more responses');
        return next;
      }),
      // eslint-disable-next-line require-yield
      getStreamedResponse: async function* () {
        throw new Error('not used');
      },
    };
    const wallet = fakeAgent();
    const agent = new Agent({ name: 'buyer', model, tools: fosayOpenAIAgentTools(wallet) });
    const result = await run(agent, 'how much budget is left?');
    expect(result.finalOutput).toBe('You have 3 USDC left.');
    expect(wallet.status).toHaveBeenCalledOnce();
    expect(JSON.stringify(calls[1]?.input)).toContain('remainingBudget');
  });
});
