import { Address, Keypair, SorobanDataBuilder, StrKey, scValToNative, xdr } from '@stellar/stellar-sdk';
import type { rpc } from '@stellar/stellar-sdk';
import { describe, expect, it, vi } from 'vitest';

import { AgentSigner } from '../auth';
import type { FosayClient, Mandate } from '../clients';
import { FosayClient as RealClient } from '../clients';
import { TESTNET } from '../config';
import { recipientLimitsToScVal, validateRecipientLimits } from '../scval';
import { FosayExactStellarScheme } from '../x402/scheme';

const wallet = StrKey.encodeContract(Buffer.alloc(32, 5));
const shop = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const id = { wallet, payRule: 1, askRule: 2 };

const mandate = (patch: Partial<Mandate> = {}): Mandate => ({
  token: TESTNET.usdcId,
  budget: 50_000_000n,
  periodLedgers: 17_280,
  maxPerTx: 20_000_000n,
  recipients: [],
  mandateHash: '00'.repeat(32),
  paused: false,
  recipientLimits: [{ to: shop, budget: 10_000_000n }],
  ...patch,
});

function transferEntry(to: string, amount: bigint): xdr.SorobanAuthorizationEntry {
  const spec = new RealClient(TESTNET, {} as rpc.Server).transferInvoke(wallet, to, amount);
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(wallet).toScAddress(),
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(spec.contract).toScAddress(),
          functionName: spec.fn,
          args: spec.args,
        }),
      ),
      subInvocations: [],
    }),
  });
}

function setup(m: Mandate, leftForShop: bigint, to: string, amount: bigint) {
  const server = {
    simulateTransaction: vi.fn(async () => ({
      _parsed: true,
      id: '1',
      latestLedger: 1_000,
      events: [],
      minResourceFee: '100',
      transactionData: new SorobanDataBuilder(),
      result: { auth: [transferEntry(to, amount)], retval: xdr.ScVal.scvVoid() },
    })),
    getLatestLedger: async () => ({ sequence: 1_000 }),
  } as unknown as rpc.Server;
  const real = new RealClient(TESTNET, server);
  const remainingFor = vi.fn(async () => leftForShop);
  const client = {
    cfg: TESTNET,
    server,
    getMandate: vi.fn(async () => m),
    remainingBudget: vi.fn(async () => 50_000_000n),
    remainingFor,
    transferInvoke: real.transferInvoke.bind(real),
  } as unknown as FosayClient;
  const scheme = new FosayExactStellarScheme(client, new AgentSigner(TESTNET, id, Keypair.random().secret()));
  return { scheme, remainingFor };
}

const req = (to: string, amount: bigint) => ({
  scheme: 'exact',
  network: 'stellar:testnet' as const,
  asset: TESTNET.usdcId,
  amount: amount.toString(),
  payTo: to,
  maxTimeoutSeconds: 120,
  extra: { areFeesSponsored: true },
});

describe('recipient limits', () => {
  it('asks for approval when a payment is over the recipient’s own budget', async () => {
    const { scheme, remainingFor } = setup(mandate(), 2_000_000n, shop, 5_000_000n);
    await expect(scheme.createPaymentPayload(2, req(shop, 5_000_000n))).rejects.toMatchObject({
      code: 'NEEDS_APPROVAL',
      details: { reason: 'over_recipient_budget', payTo: shop },
    });
    expect(remainingFor).toHaveBeenCalledWith(wallet, 1, shop);
  });

  it('pays within the recipient’s budget, and only checks it for limited recipients', async () => {
    const ok = setup(mandate(), 9_000_000n, shop, 5_000_000n);
    await expect(ok.scheme.createPaymentPayload(2, req(shop, 5_000_000n))).resolves.toBeDefined();
    const free = setup(mandate(), 0n, other, 5_000_000n);
    await expect(free.scheme.createPaymentPayload(2, req(other, 5_000_000n))).resolves.toBeDefined();
    expect(free.remainingFor).not.toHaveBeenCalled();
  });

  it('works with mandates from before recipient limits existed', async () => {
    const { recipientLimits: _gone, ...old } = mandate();
    const { scheme, remainingFor } = setup(old, 0n, shop, 5_000_000n);
    await expect(scheme.createPaymentPayload(2, req(shop, 5_000_000n))).resolves.toBeDefined();
    expect(remainingFor).not.toHaveBeenCalled();
  });

  it('validates and encodes limits the way the contract expects', () => {
    const m = { budget: 10n, recipients: [] as string[] };
    expect(() => validateRecipientLimits([{ to: shop, budget: 10n }], m)).not.toThrow();
    expect(() => validateRecipientLimits([{ to: shop, budget: 11n }], m)).toThrow(/1..=/);
    expect(() => validateRecipientLimits([{ to: shop, budget: 0n }], m)).toThrow(/1..=/);
    expect(() =>
      validateRecipientLimits(
        [
          { to: shop, budget: 1n },
          { to: shop, budget: 2n },
        ],
        m,
      ),
    ).toThrow(/twice/);
    expect(() =>
      validateRecipientLimits([{ to: shop, budget: 1n }], { budget: 10n, recipients: [other] }),
    ).toThrow(/allowlist/);
    const six = Array.from({ length: 6 }, () => ({ to: Keypair.random().publicKey(), budget: 1n }));
    expect(() => validateRecipientLimits(six, m)).toThrow(/at most 5/);

    const v = recipientLimitsToScVal([{ to: shop, budget: 7n }]);
    expect(scValToNative(v)).toEqual([{ budget: 7n, to: shop }]);
  });
});
