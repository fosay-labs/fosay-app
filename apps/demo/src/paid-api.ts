/**
 * A minimal paid HTTP API that speaks x402 v2 (`exact` scheme on Stellar). Unpaid requests
 * get HTTP 402 with the payment requirements in `PAYMENT-REQUIRED`; a request carrying a
 * `PAYMENT-SIGNATURE` is verified and settled on chain, then answered with the data and a
 * `PAYMENT-RESPONSE` header naming the settlement transaction.
 *
 * Verification and settlement use the official `@x402/stellar` facilitator code with its
 * default settings (including its fee ceiling), run in-process with a testnet key, so the
 * demo needs no hosted facilitator and no API key.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import { createEd25519Signer } from '@x402/stellar';
import { ExactStellarScheme } from '@x402/stellar/exact/facilitator';

export interface PaidRoute {
  /** Path such as `/report`. */
  path: string;
  /** Price in the asset's base units (7 decimals for Stellar assets). */
  amount: bigint;
  description: string;
  /** Body returned once paid. */
  body: () => unknown;
}

export interface PaidApiOptions {
  network: 'testnet';
  /** Stellar asset contract the API is paid in. */
  asset: string;
  /** Account that receives payments. */
  payTo: string;
  /** Secret of the facilitator account that submits settlements and pays their fees. */
  facilitatorSecret: string;
  routes: PaidRoute[];
  maxTimeoutSeconds?: number;
}

/** What one settled payment looked like, for the demo report. */
export interface Settled {
  path: string;
  amount: bigint;
  payer: string;
  transaction: string;
}

/** Verifies and settles a payload; the official facilitator behind an interface for tests. */
export interface Facilitator {
  verify(p: PaymentPayload, r: PaymentRequirements): Promise<{ isValid: boolean; invalidReason?: string }>;
  settle(
    p: PaymentPayload,
    r: PaymentRequirements,
  ): Promise<{ success: boolean; transaction: string; payer?: string; errorReason?: string }>;
}

export function officialFacilitator(o: Pick<PaidApiOptions, 'network' | 'facilitatorSecret'>): Facilitator {
  return new ExactStellarScheme([
    createEd25519Signer(o.facilitatorSecret, `stellar:${o.network}`),
  ]) as unknown as Facilitator;
}

export function requirementsFor(o: PaidApiOptions, route: PaidRoute): PaymentRequirements {
  return {
    scheme: 'exact',
    network: `stellar:${o.network}`,
    asset: o.asset,
    amount: route.amount.toString(),
    payTo: o.payTo,
    maxTimeoutSeconds: o.maxTimeoutSeconds ?? 120,
    extra: { areFeesSponsored: true },
  };
}

export interface PaidApi {
  url: string;
  settled: Settled[];
  close(): Promise<void>;
}

export async function startPaidApi(
  o: PaidApiOptions,
  facilitator = officialFacilitator(o),
): Promise<PaidApi> {
  const settled: Settled[] = [];
  const server = http.createServer((req, res) => {
    void handle(req, res).catch((e: unknown) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const route = o.routes.find((r) => r.path === url.pathname);
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    const reqs = requirementsFor(o, route);
    const paymentRequired = encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: url.pathname, description: route.description, mimeType: 'application/json' },
      accepts: [reqs],
    });
    const sig = req.headers['payment-signature'];
    if (typeof sig !== 'string') {
      res.writeHead(402, { 'PAYMENT-REQUIRED': paymentRequired, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'payment required', amount: reqs.amount, asset: reqs.asset }));
      return;
    }
    const payload = decodePaymentSignatureHeader(sig);
    const v = await facilitator.verify(payload, reqs);
    if (!v.isValid) {
      res.writeHead(402, { 'PAYMENT-REQUIRED': paymentRequired, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'payment rejected', reason: v.invalidReason ?? 'invalid' }));
      return;
    }
    const s = await facilitator.settle(payload, reqs);
    if (!s.success) {
      res.writeHead(402, { 'PAYMENT-REQUIRED': paymentRequired, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'settlement failed', reason: s.errorReason ?? 'unknown' }));
      return;
    }
    const payer = s.payer ?? '';
    settled.push({ path: route.path, amount: route.amount, payer, transaction: s.transaction });
    res.writeHead(200, {
      'content-type': 'application/json',
      'PAYMENT-RESPONSE': encodePaymentResponseHeader({
        success: true,
        transaction: s.transaction,
        network: reqs.network,
        payer,
      }),
    });
    res.end(JSON.stringify(route.body()));
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    settled,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
