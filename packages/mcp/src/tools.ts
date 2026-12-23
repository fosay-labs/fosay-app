import { fosayTools, runFosayTool, toolError } from '@fosay/tools';
import type { AgentLike, FetchPaid } from '@fosay/tools';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

// The tool definitions live in @fosay/tools and are shared with the agent framework adapters.
export { LEDGERS_PER_HOUR, MAX_BODY_CHARS, intentView, money, statusView } from '@fosay/tools';
export type { AgentLike, FetchPaid } from '@fosay/tools';

export interface ToolResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export function ok(data: unknown): ToolResult {
  const text = JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2);
  return { content: [{ type: 'text', text }] };
}

export function fail(e: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(toolError(e)) }], isError: true };
}

/** Registers the FOSAY wallet tools on an MCP server. */
export function registerFosayTools(
  server: McpServer,
  agent: AgentLike,
  deps: { fetchPaid?: FetchPaid } = {},
): void {
  for (const t of fosayTools(agent, deps)) {
    const config = {
      title: t.title,
      description: t.description,
      ...(Object.keys(t.shape).length > 0 ? { inputSchema: t.shape } : {}),
    };
    server.registerTool(t.name, config, async (args: unknown) => {
      const r = await runFosayTool(t, args);
      return r.ok ? ok(r.data) : { ...ok(r.data), isError: true };
    });
  }
}
