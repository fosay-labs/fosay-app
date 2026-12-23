import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http';
import { describe, expect, it, vi } from 'vitest';

import { startPaidApi } from '../paid-api';
import type { Facilitator, PaidApiOptions } from '../paid-api';
import { renderMarkdown } from '../report';

const opts: PaidApiOptions = {
  network: 'testnet',
  asset: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
  payTo: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
  facilitatorSecret: 'unused-in-tests',
  routes: [{ path: '/report', amount: 10_000_000n, description: 'report', body: () => ({ ok: 1 }) }],
};

function facilitator(valid: boolean, settled = true): Facilitator {
  return {
    verify: vi.fn().mockResolvedValue({ isValid: valid, invalidReason: valid ? undefined : 'bad_sig' }),
    settle: vi.fn().mockResolvedValue({ success: settled, transaction: 'ab'.repeat(32), payer: 'CWALLET' }),
  };
}

const payment = (accepted: unknown) =>
  encodePaymentSignatureHeader({ x402Version: 2, accepted, payload: { transaction: 'AAAA' } } as never);

describe('paid API', () => {
  it('answers an unpaid request with 402 and x402 v2 requirements', async () => {
    const api = await startPaidApi(opts, facilitator(true));
    try {
      const res = await fetch(`${api.url}/report`);
      expect(res.status).toBe(402);
      const req = decodePaymentRequiredHeader(res.headers.get('PAYMENT-REQUIRED') ?? '');
      expect(req.x402Version).toBe(2);
      expect(req.accepts[0]).toMatchObject({
        scheme: 'exact',
        network: 'stellar:testnet',
        amount: '10000000',
        asset: opts.asset,
        payTo: opts.payTo,
      });
    } finally {
      await api.close();
    }
  });

  it('verifies, settles and returns the data with a PAYMENT-RESPONSE', async () => {
    const f = facilitator(true);
    const api = await startPaidApi(opts, f);
    try {
      const first = await fetch(`${api.url}/report`);
      const accepted = decodePaymentRequiredHeader(first.headers.get('PAYMENT-REQUIRED') ?? '').accepts[0];
      const res = await fetch(`${api.url}/report`, { headers: { 'PAYMENT-SIGNATURE': payment(accepted) } });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: 1 });
      expect(decodePaymentResponseHeader(res.headers.get('PAYMENT-RESPONSE') ?? '').transaction).toBe(
        'ab'.repeat(32),
      );
      expect(f.settle).toHaveBeenCalledOnce();
      expect(api.settled).toHaveLength(1);
    } finally {
      await api.close();
    }
  });

  it('refuses a payment the facilitator rejects, and never settles it', async () => {
    const f = facilitator(false);
    const api = await startPaidApi(opts, f);
    try {
      const res = await fetch(`${api.url}/report`, { headers: { 'PAYMENT-SIGNATURE': payment({}) } });
      expect(res.status).toBe(402);
      expect(f.settle).not.toHaveBeenCalled();
    } finally {
      await api.close();
    }
  });

  it('returns 404 for routes it does not sell', async () => {
    const api = await startPaidApi(opts, facilitator(true));
    try {
      expect((await fetch(`${api.url}/nope`)).status).toBe(404);
    } finally {
      await api.close();
    }
  });
});

describe('demo report', () => {
  it('links every transaction to Stellar Expert and shows the error on failure', () => {
    const md = renderMarkdown({
      at: 't',
      network: 'testnet',
      ok: false,
      error: 'approval did not pay',
      steps: [{ name: 'paid', tx: 'cd'.repeat(32) }],
    });
    expect(md).toContain('FAILED');
    expect(md).toContain(`https://stellar.expert/explorer/testnet/tx/${'cd'.repeat(32)}`);
    expect(md).toContain('approval did not pay');
  });
});
