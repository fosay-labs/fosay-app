/**
 * FOSAY wallet tools for the OpenAI Agents SDK (`@openai/agents`).
 *
 *   const agent = new Agent({ name: 'buyer', tools: fosayOpenAIAgentTools(wallet) });
 *
 * Tools use strict JSON schemas: optional inputs are sent as `null` by the model and treated
 * as "not given".
 */
import { tool } from '@openai/agents';
import type { FunctionTool } from '@openai/agents';
import { z } from 'zod';

import { fosayTools, runFosayTool } from './core';
import type { AgentLike, FosayTool, FosayToolDeps } from './core';

/** Strict mode wants every field present, so `.optional()` becomes `.nullable()`. */
export function strictShape(shape: z.ZodRawShape): z.ZodRawShape {
  return Object.fromEntries(
    Object.entries(shape).map(([k, v]) => [
      k,
      v instanceof z.ZodOptional ? (v.unwrap() as z.ZodType).nullable() : v,
    ]),
  );
}

/** Drops `null` fields so the shared definition sees them as not given. */
export function dropNulls(args: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries((args ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null),
  );
}

function adapt(t: FosayTool): FunctionTool {
  return tool({
    name: t.name,
    description: t.description,
    parameters: z.object(strictShape(t.shape)),
    strict: true,
    execute: async (args: unknown) => JSON.stringify((await runFosayTool(t, dropNulls(args))).data),
  }) as unknown as FunctionTool;
}

/** The FOSAY tools as OpenAI Agents SDK function tools. */
export function fosayOpenAIAgentTools(agent: AgentLike, deps: FosayToolDeps = {}): FunctionTool[] {
  return fosayTools(agent, deps).map(adapt);
}
