import { FosayError } from '@fosay/sdk';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { vi } from 'vitest';

import type { AgentLike, FetchPaid } from '../core';

export const wallet = StrKey.encodeContract(Buffer.alloc(32, 6));
export const payTo = Keypair.random().publicKey();

export function fakeAgent(): AgentLike {
  return {
    identity: { wallet, payRule: 1, askRule: 2 },
    status: vi.fn(async () => ({
      wallet,
      payRule: 1,
      askRule: 2,
      agentPublicKey: 'ab'.repeat(32),
      balance: 1_000_000_000n,
      budget: 50_000_000n,
      remaining: 30_000_000n,
      maxPerTx: 20_000_000n,
      periodLedgers: 17_280,
      paused: false,
      pendingRequests: 1,
    })),
    propose: vi.fn(async () => ({ intentId: 7n, hash: 'cafe' })),
    cancel: vi.fn(async () => ({ hash: 'beef' })),
    requestStatus: vi.fn(async (id: bigint) => {
      if (id === 404n) throw new FosayError('NotFound', 'no such request');
      return {
        id,
        account: wallet,
        token: 'C',
        to: payTo,
        amount: 25_000_000n,
        mandateHash: '00',
        memo: 'need data',
        createdLedger: 1,
        expiresLedger: 99,
        status: 'Pending' as const,
      };
    }),
  } as unknown as AgentLike;
}

export const paidFetch = (): FetchPaid =>
  vi.fn<FetchPaid>(async () => ({
    kind: 'response' as const,
    response: new Response('{"price":1}', { status: 200 }),
    paid: true,
    transaction: 'f00d',
  }));

export const NAMES = [
  'fosay_approval_status',
  'fosay_cancel_request',
  'fosay_fetch_paid',
  'fosay_request_approval',
  'fosay_wallet_status',
];
