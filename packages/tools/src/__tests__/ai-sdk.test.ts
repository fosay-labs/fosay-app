import { generateText, stepCountIs } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';

import { fosayAiSdkTools } from '../ai-sdk';
import { NAMES, fakeAgent, paidFetch } from './fake';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

describe('Vercel AI SDK adapter', () => {
  it('exposes the five tools', () => {
    expect(Object.keys(fosayAiSdkTools(fakeAgent())).sort()).toEqual(NAMES);
  });

  it('runs a paid fetch inside generateText and feeds the result back to the model', async () => {
    const fetchPaid = paidFetch();
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'c1',
              toolName: 'fosay_fetch_paid',
              input: JSON.stringify({ url: 'https://api.example.com/report', maxAmount: '1.5' }),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: undefined },
          usage,
          warnings: [],
        },
        {
          content: [{ type: 'text', text: 'done' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage,
          warnings: [],
        },
      ],
    });
    const result = await generateText({
      model,
      tools: fosayAiSdkTools(fakeAgent(), { fetchPaid }),
      stopWhen: stepCountIs(3),
      prompt: 'buy the report',
    });
    expect(result.text).toBe('done');
    expect(fetchPaid).toHaveBeenCalledWith(
      'https://api.example.com/report',
      { method: 'GET' },
      { maxAmount: 15_000_000n },
    );
    const toolResult = result.steps[0]?.toolResults[0];
    expect(toolResult?.output).toMatchObject({ outcome: 'paid', transaction: 'f00d', body: '{"price":1}' });
  });

  it('returns { error } to the model instead of throwing', async () => {
    const tools = fosayAiSdkTools(fakeAgent());
    const exec = tools['fosay_approval_status']?.execute;
    const out = await exec?.({ requestId: '404' }, { toolCallId: 'x', messages: [] } as unknown as Parameters<
      NonNullable<typeof exec>
    >[1]);
    expect(out).toMatchObject({ error: 'NotFound' });
  });
});
