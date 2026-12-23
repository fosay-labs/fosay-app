/**
 * `pnpm --filter @fosay/api keeper:once`: one keeper pass with no database or server.
 *
 * Env (all optional):
 *  - KEEPER_SECRET: fee payer. Without it a throwaway testnet key is funded by Friendbot.
 *  - KEEPER_STATE_FILE: JSON file of wallets seen on earlier runs (read, then rewritten).
 *  - FOSAY_KEEPER_WALLETS: extra `wallet:payRule` pairs to keep, comma separated.
 *  - STELLAR_* / FOSAY_* config variables, as in `.env.example`; testnet defaults otherwise.
 * Writes a Markdown summary to GITHUB_STEP_SUMMARY when set. Exit 1 if any renewal failed.
 */
import fs from 'node:fs';
import path from 'node:path';

import { TESTNET, loadConfigFromEnv } from '@fosay/sdk';
import { Keypair, rpc } from '@stellar/stellar-sdk';

import type { KeptRule } from './standalone';
import { parseWalletList, runStandaloneKeeper } from './standalone';

const env = process.env;
const cfg = env['FOSAY_MANDATE_POLICY_ID'] ? loadConfigFromEnv(env) : TESTNET;
const server = new rpc.Server(env['STELLAR_RPC_URL'] ?? cfg.rpcUrl);

async function feePayer(): Promise<Keypair> {
  if (env['KEEPER_SECRET']) return Keypair.fromSecret(env['KEEPER_SECRET']);
  if (cfg.network !== 'testnet') throw new Error('KEEPER_SECRET is required off testnet');
  const kp = Keypair.random();
  const r = await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}`);
  return kp;
}

function readState(file: string | undefined): KeptRule[] {
  if (!file || !fs.existsSync(file)) return [];
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as { rules?: KeptRule[] };
    return parseWalletList((v.rules ?? []).map((r) => `${r.wallet}:${r.ruleId}`).join(','));
  } catch {
    return [];
  }
}

function wasmHashes(): string[] {
  const rec = path.resolve(import.meta.dirname, '../../../../deployments/testnet.json');
  if (cfg.network !== 'testnet' || !fs.existsSync(rec)) return [];
  const j = JSON.parse(fs.readFileSync(rec, 'utf8')) as { contracts?: Record<string, { wasmHash?: string }> };
  return Object.values(j.contracts ?? {}).flatMap((c) => (c.wasmHash ? [c.wasmHash] : []));
}

const stateFile = env['KEEPER_STATE_FILE'];
const report = await runStandaloneKeeper({
  server,
  cfg,
  keypair: await feePayer(),
  known: readState(stateFile),
  extra: parseWalletList(env['FOSAY_KEEPER_WALLETS']),
  wasmHashes: wasmHashes(),
});

if (stateFile) {
  fs.mkdirSync(path.dirname(path.resolve(stateFile)), { recursive: true });
  fs.writeFileSync(
    stateFile,
    JSON.stringify({ updatedAt: new Date().toISOString(), rules: report.rules }, null, 2),
  );
}
const md = [
  `### FOSAY keeper (${cfg.network})`,
  '',
  `Wallet rules kept: ${report.rules.length}. Entries renewed: ${report.renewed}. Errors: ${report.errors.length}.`,
  '',
  ...report.txs.map((h) => `- extend tx \`${h}\``),
  ...report.errors.map((e) => `- error${e.wallet ? ` (${e.wallet})` : ''}: ${e.error}`),
].join('\n');
console.info(md);
if (env['GITHUB_STEP_SUMMARY']) fs.appendFileSync(env['GITHUB_STEP_SUMMARY'], `${md}\n`);
process.exit(report.errors.length > 0 ? 1 : 0);
