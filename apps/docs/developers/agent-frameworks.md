# Agent frameworks

`@fosay/tools` gives the agent's FOSAY wallet to agent frameworks directly, without running the
MCP server. It has the same five tools as [the MCP server](./mcp), built from one shared
definition, so names, inputs, limits and outputs match everywhere:

`fosay_wallet_status`, `fosay_fetch_paid`, `fosay_request_approval`, `fosay_approval_status`,
`fosay_cancel_request`.

Pair the agent with `fosay-agent` first, then load it in your process. The agent key stays on
that machine and no tool returns it.

```ts
import { loadAgentRuntime } from '@fosay/agent';

const { agent } = loadAgentRuntime(process.env);
```

## Vercel AI SDK

```ts
import { generateText, stepCountIs } from 'ai';
import { fosayAiSdkTools } from '@fosay/tools/ai-sdk';

const result = await generateText({
  model, // any AI SDK model
  tools: fosayAiSdkTools(agent),
  stopWhen: stepCountIs(5),
  prompt: 'Get the market report from https://paid-api.example/report. Spend at most 1 USDC.',
});
```

Works with `streamText` and `ToolLoopAgent` the same way. Needs `ai` 7 or newer.

## OpenAI Agents SDK

```ts
import { Agent, run } from '@openai/agents';
import { fosayOpenAIAgentTools } from '@fosay/tools/openai-agents';

const buyer = new Agent({
  name: 'buyer',
  instructions: 'Buy data within the wallet budget. Ask the owner when a price is over the cap.',
  tools: fosayOpenAIAgentTools(agent),
});
const result = await run(buyer, 'Get the market report from https://paid-api.example/report');
```

The tools use strict JSON schemas, so the model sends every field and uses `null` for the
optional ones (`method`, `body`, `maxAmount`, `ttlHours`); `null` means "not given". Needs
`@openai/agents` 0.25 or newer.

## LangChain.js and LangGraph.js

```ts
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { fosayLangChainTools } from '@fosay/tools/langchain';

const buyer = createReactAgent({ llm, tools: fosayLangChainTools(agent) });
```

Each tool returns a JSON string, which is what chat models expect in a tool message. Needs
`@langchain/core` 1 or newer.

## Errors

A failed call doesn't throw into the framework. It returns `{ "error": "<code>", "message": "…" }`
so the model can read it and react: for example `BudgetExceeded`, `PerTxLimitExceeded`,
`NotFound` or `INVALID_INPUT`. See [contract errors](../contracts/errors).

## Your own framework

`fosayTools(agent)` from `@fosay/tools` returns the definitions (name, description, zod input
shape, `run`), and `runFosayTool(tool, args)` validates input and returns `{ ok, data }`. Wrap
those for any framework that takes a name, a description, a schema and a function.
