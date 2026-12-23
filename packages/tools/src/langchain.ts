/**
 * FOSAY wallet tools for LangChain.js / LangGraph.js (`@langchain/core`).
 *
 *   const agent = createReactAgent({ llm, tools: fosayLangChainTools(wallet) });
 *
 * Each tool returns a JSON string, which is what chat models expect from a tool message.
 */
import { tool } from '@langchain/core/tools';
import type { StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';

import { fosayTools, runFosayTool } from './core';
import type { AgentLike, FosayToolDeps } from './core';

/** The FOSAY tools as LangChain structured tools. */
export function fosayLangChainTools(agent: AgentLike, deps: FosayToolDeps = {}): StructuredToolInterface[] {
  return fosayTools(agent, deps).map(
    (t) =>
      tool(async (args: unknown) => JSON.stringify((await runFosayTool(t, args)).data), {
        name: t.name,
        description: t.description,
        schema: z.object(t.shape),
      }) as unknown as StructuredToolInterface,
  );
}
