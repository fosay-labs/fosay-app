/**
 * Framework-neutral FOSAY wallet tools.
 *
 * One definition per tool (name, description, zod input shape, run). The MCP server and the
 * framework adapters (`@fosay/tools/ai-sdk`, `/openai-agents`, `/langchain`) are thin wrappers
 * over these, so every agent framework gets the same tools, limits and error shape.
 */
import { fosayFetch } from '@fosay/agent';
import type { AgentStatus, FosayAgent, FosayFetchOptions, FosayFetchResult } from '@fosay/agent';
import { FosayError, decodeError, fromBaseUnits, toBaseUnits } from '@fosay/sdk';
import type { Intent } from '@fosay/sdk';
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';

/** Ledgers per hour at ~5 s per ledger. */
export const LEDGERS_PER_HOUR = 720;
/** Response bodies returned to the model are truncated to this many characters. */
export const MAX_BODY_CHARS = 20_000;

/** The part of `FosayAgent` the tools use (lets tests pass a fake). */
export type AgentLike = Pick<FosayAgent, 'identity' | 'status' | 'propose' | 'cancel' | 'requestStatus'>;

export type FetchPaid = (
  url: string,
  init: RequestInit,
  opts: FosayFetchOptions,
) => Promise<FosayFetchResult>;

export interface FosayToolDeps {
  /** Override the paid fetch (tests, custom transports). Defaults to `fosayFetch`. */
  fetchPaid?: FetchPaid;
}

/** One FOSAY tool, independent of any agent framework. */
export interface FosayTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  /** Input fields. Optional fields are `.optional()`; adapters convert them where needed. */
  shape: S;
  /** Runs the tool. Throws on failure; use `runFosayTool` for the `{ error, message }` shape. */
  run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>;
}

/** What a tool call returns to a model when it fails. Never contains key material. */
export interface FosayToolError {
  error: string;
  message: string;
}

/** Amounts are reported in USDC and in base units (7 decimals). */
export function money(units: bigint): { usdc: string; baseUnits: string } {
  return { usdc: fromBaseUnits(units), baseUnits: units.toString() };
}

/** An amount in any 7-decimal Stellar asset. */
export function units(baseUnits: bigint): { amount: string; baseUnits: string } {
  return { amount: fromBaseUnits(baseUnits), baseUnits: baseUnits.toString() };
}

export function statusView(s: AgentStatus) {
  return {
    wallet: s.wallet,
    balance: money(s.balance),
    budget: money(s.budget),
    remainingBudget: money(s.remaining),
    maxPerPayment: money(s.maxPerTx),
    periodLedgers: s.periodLedgers,
    paused: s.paused,
    pendingRequests: s.pendingRequests,
    // Every asset with a budget, USDC first. Stellar assets use 7 decimals.
    assets: (s.assets ?? []).map((a) => ({
      token: a.token,
      balance: units(a.balance),
      budget: units(a.budget),
      remainingBudget: units(a.remaining),
      maxPerPayment: units(a.maxPerTx),
      periodLedgers: a.periodLedgers,
      paused: a.paused,
    })),
  };
}

export function intentView(i: Intent) {
  return {
    id: i.id.toString(),
    status: i.status,
    amount: money(i.amount),
    to: i.to,
    memo: i.memo,
    expiresLedger: i.expiresLedger,
  };
}

/** JSON-safe copy: bigints become strings. */
export function toJson(data: unknown): unknown {
  return JSON.parse(JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));
}

export function toolError(e: unknown): FosayToolError {
  const fe = decodeError(e);
  return { error: fe.code, message: fe.message };
}

/** Runs a tool and returns its JSON-safe result, or `{ error, message }` when it fails. */
export async function runFosayTool(
  tool: FosayTool,
  args: unknown,
): Promise<{ ok: true; data: unknown } | { ok: false; data: FosayToolError }> {
  try {
    const parsed = z.object(tool.shape).parse(args ?? {});
    return { ok: true, data: toJson(await tool.run(parsed)) };
  } catch (e) {
    if (e instanceof z.ZodError) {
      return { ok: false, data: { error: 'INVALID_INPUT', message: z.prettifyError(e) } };
    }
    return { ok: false, data: toolError(e) };
  }
}

const usdcAmount = z
  .string()
  .regex(/^\d+(\.\d{1,7})?$/, 'a positive USDC amount like "2.5"')
  .describe('Amount in USDC, e.g. "2.5"');

const requestId = z.string().regex(/^\d+$/).describe('Request id returned earlier');

function define<S extends z.ZodRawShape>(t: FosayTool<S>): FosayTool {
  return t as unknown as FosayTool;
}

/** The five FOSAY wallet tools, bound to one agent. */
export function fosayTools(agent: AgentLike, deps: FosayToolDeps = {}): FosayTool[] {
  const fetchPaid: FetchPaid =
    deps.fetchPaid ?? ((url, init, opts) => fosayFetch(agent as FosayAgent, url, init, opts));

  return [
    define({
      name: 'fosay_wallet_status',
      title: 'FOSAY wallet status',
      description:
        'Balance, remaining budget, per-payment cap and pending approval requests of the FOSAY wallet this agent spends from.',
      shape: {},
      run: async () => statusView(await agent.status()),
    }),
    define({
      name: 'fosay_fetch_paid',
      title: 'Fetch a URL, paying x402 from the FOSAY wallet',
      description:
        'Fetches a URL. If it answers HTTP 402 (x402 on Stellar), pays from the FOSAY wallet when the price fits ' +
        'the mandate and maxAmount; otherwise opens an approval request for the owner and returns its id ' +
        'instead of paying. Check later with fosay_approval_status.',
      shape: {
        url: z.url().describe('URL to fetch'),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
        body: z.string().max(100_000).optional().describe('Request body (sent as-is)'),
        maxAmount: usdcAmount.optional().describe('Never pay more than this in one payment (USDC)'),
      },
      run: async ({ url, method, body, maxAmount }) => {
        const r = await fetchPaid(
          url,
          { method: method ?? 'GET', ...(body === undefined ? {} : { body }) },
          maxAmount === undefined ? {} : { maxAmount: toBaseUnits(maxAmount) },
        );
        if (r.kind === 'approval_requested') {
          return {
            outcome: 'approval_requested',
            reason: r.reason,
            requestId: r.intentId.toString(),
            asset: r.asset,
            amount: money(r.amount),
            payTo: r.payTo,
            note: 'Not paid. The wallet owner was asked to approve this payment.',
          };
        }
        const text = await r.response.text();
        return {
          outcome: r.paid ? 'paid' : 'free',
          status: r.response.status,
          ...(r.transaction ? { transaction: r.transaction } : {}),
          body: text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…[truncated]` : text,
        };
      },
    }),
    define({
      name: 'fosay_request_approval',
      title: 'Ask the wallet owner to approve a payment',
      description:
        'Opens an approval request on the FOSAY wallet for a payment the agent cannot make on its own ' +
        '(over budget or over the per-payment cap). The owner approves or rejects it on their phone.',
      shape: {
        to: z.string().describe('Recipient Stellar address (G… or C…)'),
        amount: usdcAmount,
        memo: z.string().min(1).max(140).describe('Why the agent needs this payment (shown to the owner)'),
        ttlHours: z
          .number()
          .int()
          .min(1)
          .max(168)
          .optional()
          .describe('How long the request stays open (default 24)'),
      },
      run: async ({ to, amount, memo, ttlHours }) => {
        if (!StrKey.isValidEd25519PublicKey(to) && !StrKey.isValidContract(to)) {
          throw new FosayError('INVALID_INPUT', `not a Stellar address: ${to}`);
        }
        const units = toBaseUnits(amount);
        const { intentId, hash } = await agent.propose({
          to,
          amount: units,
          memo,
          ttlLedgers: (ttlHours ?? 24) * LEDGERS_PER_HOUR,
        });
        return { requestId: intentId.toString(), amount: money(units), to, transaction: hash };
      },
    }),
    define({
      name: 'fosay_approval_status',
      title: 'Status of an approval request',
      description: 'Pending, Executed (approved and paid), Cancelled (rejected or withdrawn) or Expired.',
      shape: { requestId },
      run: async ({ requestId: id }) => intentView(await agent.requestStatus(BigInt(id))),
    }),
    define({
      name: 'fosay_cancel_request',
      title: 'Withdraw an approval request',
      description: "Withdraws one of this wallet's pending approval requests.",
      shape: { requestId },
      run: async ({ requestId: id }) => {
        const { hash } = await agent.cancel(BigInt(id));
        return { requestId: id, cancelled: true, transaction: hash };
      },
    }),
  ];
}
