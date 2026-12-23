/**
 * `pnpm --filter @fosay/demo live`: the whole FOSAY story on Stellar testnet, end to end,
 * with nothing to set up. It creates fresh throwaway keys funded by Friendbot each run.
 *
 *   1. A test dollar (FUSD) and a FOSAY wallet: the canonical OZ smart account, owned by an
 *      Ed25519 key that stands in for the passkey.
 *   2. The owner connects an agent: a `:pay` rule guarded by fosay-mandate-policy (2 FUSD
 *      per payment, 5 FUSD budget per day) and an `:ask` rule on fosay-approvals.
 *   3. A paid API (x402 v2, settled by the official @x402/stellar facilitator code) sells
 *      a report for 1 FUSD and a deep report for 3 FUSD.
 *   4. The agent, using `fosayFetch` from @fosay/agent, buys the report twice on its own.
 *   5. It tries the 3 FUSD deep report: over its cap, so it opens an approval request.
 *   6. The owner approves it; the request executes and the API is paid.
 *
 * Writes `live-demo.json` and a Markdown summary (to GITHUB_STEP_SUMMARY when set).
 * Exits 1 if any step doesn't end the way the story says it should.
 */
import fs from 'node:fs';

import { FosayAgent, fosayFetch } from '@fosay/agent';
import type { Submitter } from '@fosay/agent';
import {
  TESTNET,
  addressAuthEntries,
  assembleWithAuth,
  buildInvoke,
  mandateHash,
  mandateParamsToScVal,
  simulate,
} from '@fosay/sdk';
import type { FosayConfig } from '@fosay/sdk';
import { Address, Asset, Operation, hash, rpc, xdr } from '@stellar/stellar-sdk';

import {
  UNIT,
  addr,
  callContract,
  extendFootprintOf,
  externalSigner,
  friendbot,
  i128,
  ownerSigner,
  randomKeys,
  send,
} from './chain';
import { startPaidApi } from './paid-api';
import { renderMarkdown, type DemoReport } from './report';

const DAY = 17_280;
const keys = randomKeys(['funder', 'issuer', 'merchant', 'facilitator', 'owner', 'agent'] as const);
const server = new rpc.Server(TESTNET.rpcUrl);
const report: DemoReport = { at: new Date().toISOString(), network: 'testnet', steps: [], ok: false };
const step = (name: string, data: Record<string, unknown> = {}) => {
  report.steps.push({ name, ...data });
  console.info(
    `✓ ${name}`,
    JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)),
  );
};

async function main() {
  for (const k of [keys.funder, keys.issuer, keys.merchant, keys.facilitator]) await friendbot(k.publicKey());

  // 1. test dollar + wallet
  const asset = new Asset('FUSD', keys.issuer.publicKey());
  const token = asset.contractId(TESTNET.networkPassphrase);
  const cfg: FosayConfig = { ...TESTNET, usdcId: token };
  await send(server, cfg, keys.funder, Operation.createStellarAssetContract({ asset }));
  await send(server, cfg, keys.merchant, Operation.changeTrust({ asset }));
  const created = await send(
    server,
    cfg,
    keys.funder,
    Operation.createCustomContract({
      address: new Address(keys.funder.publicKey()),
      wasmHash: Buffer.from(cfg.accountWasmHash, 'hex'),
      salt: hash(Buffer.from(`fosay-live-demo:${keys.owner.publicKey()}`)),
      constructorArgs: [
        xdr.ScVal.scvVec([externalSigner(cfg.ed25519VerifierId, keys.owner)]),
        xdr.ScVal.scvMap([]),
      ],
    }),
  );
  const wallet = String(created.returnValue);
  const mint = Operation.invokeContractFunction({
    contract: token,
    function: 'mint',
    args: [addr(wallet), i128(100n * UNIT)],
  });
  await send(server, cfg, keys.issuer, mint);
  step('created a FOSAY wallet holding 100 FUSD', { wallet, token, tx: created.hash });

  // 2. owner connects the agent
  const validUntil = (await server.getLatestLedger()).sequence + 30 * DAY;
  const doc = {
    v: 1 as const,
    agentName: 'live-demo-agent',
    purpose: 'FOSAY daily live demo',
    token,
    budget: String(5n * UNIT),
    periodLedgers: DAY,
    maxPerTx: String(2n * UNIT),
    recipients: [],
    validUntilLedger: validUntil,
    createdAt: report.at,
  };
  const params = mandateParamsToScVal({
    budget: 5n * UNIT,
    periodLedgers: DAY,
    maxPerTx: 2n * UNIT,
    recipients: [],
    mandateHash: mandateHash(doc),
  });
  const rule = (ctx: string, name: string, policies: xdr.ScVal) =>
    Operation.invokeContractFunction({
      contract: wallet,
      function: 'add_context_rule',
      args: [
        callContract(ctx),
        xdr.ScVal.scvString(name),
        xdr.ScVal.scvU32(validUntil),
        xdr.ScVal.scvVec([externalSigner(cfg.ed25519VerifierId, keys.agent)]),
        policies,
      ],
    });
  const policies = xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: addr(cfg.mandatePolicyId), val: params })]);
  const pay = await send(
    server,
    cfg,
    keys.funder,
    rule(token, 'agt1:pay', policies),
    ownerSigner(cfg, keys.owner, [0]),
  );
  const ask = await send(
    server,
    cfg,
    keys.funder,
    rule(cfg.approvalsId, 'agt1:ask', xdr.ScVal.scvMap([])),
    ownerSigner(cfg, keys.owner, [0]),
  );
  const identity = {
    wallet,
    payRule: Number((pay.returnValue as { id: number }).id),
    askRule: Number((ask.returnValue as { id: number }).id),
  };
  step('owner connected the agent: 2 FUSD per payment, 5 FUSD a day', {
    ...identity,
    txs: [pay.hash, ask.hash],
  });

  // the agent submits its own propose through the funder (the hosted API's relayer does this in the app)
  const submitter: Submitter = {
    async submit({ func, auth }) {
      const op = Operation.invokeHostFunction({
        func: xdr.HostFunction.fromXDR(func, 'base64'),
        auth: auth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, 'base64')),
      });
      return { hash: (await send(server, cfg, keys.funder, op)).hash };
    },
  };
  const agent = new FosayAgent({ cfg, identity, secret: keys.agent.secret(), submitter });

  // keeper step: renew everything a signed payment touches, including what __check_auth
  // reads (rules, signers, policy), so payments fit the facilitator's fee ceiling
  const probeTx = buildInvoke(cfg, agent.client.transferInvoke(wallet, keys.merchant.publicKey(), UNIT));
  const recorded = await simulate(server, probeTx);
  const exp = (await server.getLatestLedger()).sequence + 60;
  const signedProbe = await Promise.all(addressAuthEntries(recorded).map((e) => agent.signer.sign(e, exp)));
  const { sim: enforced } = await assembleWithAuth(server, cfg, probeTx, signedProbe);
  const kept = await extendFootprintOf(server, cfg, keys.funder, enforced, 31 * DAY);
  step('keeper renewed the payment footprint', { entries: kept.returnValue, tx: kept.hash });

  // 3. paid API
  const api = await startPaidApi({
    network: 'testnet',
    asset: token,
    payTo: keys.merchant.publicKey(),
    facilitatorSecret: keys.facilitator.secret(),
    routes: [
      {
        path: '/report',
        amount: UNIT,
        description: 'market report',
        body: () => ({ report: 'XLM/USDC daily' }),
      },
      {
        path: '/deep-report',
        amount: 3n * UNIT,
        description: 'deep report',
        body: () => ({ report: 'deep' }),
      },
    ],
  });

  try {
    // 4. two payments on its own
    for (let i = 1; i <= 2; i++) {
      const r = await fosayFetch(agent, `${api.url}/report`);
      if (r.kind !== 'response' || !r.paid || !r.response.ok) throw new Error(`report ${i} was not paid`);
      step(`agent paid 1 FUSD for /report on its own (${i} of 2)`, { tx: r.transaction });
    }
    step('budget left after two payments', { remainingFUSD: Number(await agent.remainingBudget()) / 1e7 });

    // 5. over its cap: asks instead
    const ask3 = await fosayFetch(agent, `${api.url}/deep-report`, {}, { memo: 'deep report, 3 FUSD' });
    if (ask3.kind !== 'approval_requested') throw new Error('3 FUSD payment went through without approval');
    step('agent asked for approval: 3 FUSD is over its 2 FUSD cap', {
      intentId: ask3.intentId,
      reason: ask3.reason,
      tx: ask3.hash,
    });

    // 6. owner approves
    const before = await agent.client.tokenBalance(keys.merchant.publicKey());
    const exec = await send(
      server,
      cfg,
      keys.funder,
      Operation.invokeContractFunction({
        contract: cfg.approvalsId,
        function: 'execute',
        args: [xdr.ScVal.scvU64(xdr.Uint64(ask3.intentId))],
      }),
      ownerSigner(cfg, keys.owner, [0, 0]),
    );
    const after = await agent.client.tokenBalance(keys.merchant.publicKey());
    const intent = await agent.client.getIntent(ask3.intentId);
    if (intent.status !== 'Executed' || after - before !== 3n * UNIT) throw new Error('approval did not pay');
    step('owner approved; the 3 FUSD request was paid', { status: intent.status, tx: exec.hash });

    // 7. owner gives the merchant its own budget inside the mandate: 1 FUSD a day
    const merchant = keys.merchant.publicKey();
    const limitDoc = { ...doc, purpose: 'FOSAY daily live demo, merchant capped at 1 FUSD a day' };
    const limitSpec = agent.client.setRecipientLimitsInvoke(
      wallet,
      identity.payRule,
      [{ to: merchant, budget: UNIT }],
      mandateHash(limitDoc),
    );
    const limited = await send(
      server,
      cfg,
      keys.funder,
      Operation.invokeContractFunction({
        contract: limitSpec.contract,
        function: limitSpec.fn,
        args: limitSpec.args,
      }),
      ownerSigner(cfg, keys.owner, [0]),
    );
    const forMerchant = await agent.client.remainingFor(wallet, identity.payRule, merchant);
    if (forMerchant !== UNIT) throw new Error(`merchant budget is ${forMerchant}, expected 1 FUSD`);
    step('owner capped this merchant at 1 FUSD a day, inside the 5 FUSD budget', { tx: limited.hash });

    const within = await fosayFetch(agent, `${api.url}/report`);
    if (within.kind !== 'response' || !within.paid) throw new Error('payment within the merchant cap was not paid');
    step("agent paid 1 FUSD, the merchant's whole budget", { tx: within.transaction });

    const overMerchant = await fosayFetch(agent, `${api.url}/report`, {}, { memo: 'report, merchant cap reached' });
    if (overMerchant.kind !== 'approval_requested' || overMerchant.reason !== 'over_recipient_budget') {
      throw new Error('payment over the merchant cap was not turned into an approval request');
    }
    step("agent asked for approval: the merchant's 1 FUSD is used up, though 2 FUSD of budget is left", {
      intentId: overMerchant.intentId,
      reason: overMerchant.reason,
      tx: overMerchant.hash,
    });
    report.ok = true;
  } finally {
    await api.close();
  }
}

try {
  await main();
} catch (e) {
  report.error = e instanceof Error ? e.message : String(e);
  console.error(`✗ ${report.error}`);
}
const json = JSON.stringify(report, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v), 2);
fs.writeFileSync(process.env['LIVE_DEMO_OUT'] ?? 'live-demo.json', `${json}\n`);
const md = renderMarkdown(report);
if (process.env['GITHUB_STEP_SUMMARY']) fs.appendFileSync(process.env['GITHUB_STEP_SUMMARY'], `${md}\n`);
process.exit(report.ok ? 0 : 1);
