/**
 * FOSAY wallet tools for the Vercel AI SDK (`ai`).
 *
 *   const result = await generateText({ model, tools: fosayAiSdkTools(agent), prompt });
 */
import { tool } from 'ai';
import type { Tool } from 'ai';
import { z } from 'zod';

import { fosayTools, runFosayTool } from './core';
import type { AgentLike, FosayToolDeps } from './core';

/** The FOSAY tools keyed by name, ready for `generateText` / `streamText` `tools`. */
export function fosayAiSdkTools(agent: AgentLike, deps: FosayToolDeps = {}): Record<string, Tool> {
  return Object.fromEntries(
    fosayTools(agent, deps).map((t) => [
      t.name,
      tool({
        description: t.description,
        inputSchema: z.object(t.shape),
        execute: async (args: unknown) => (await runFosayTool(t, args)).data,
      }),
    ]),
  );
}
