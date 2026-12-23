import fs from 'node:fs';
import path from 'node:path';

import { FosayError, decodePairing, encodePairing, loadConfigFromEnv, pairingSchema } from '@fosay/sdk';
import type { AgentIdentity, AssetRule, FosayConfig, Pairing } from '@fosay/sdk';
import { StrKey } from '@stellar/stellar-sdk';

import { FosayAgent } from './agent';
import { expandHome, keyInfo, loadAgentSecret } from './keys';

export { decodePairing, encodePairing, pairingSchema };
export type { Pairing };

type Env = Record<string, string | undefined>;

export function walletFile(env: Env): string {
  return expandHome(env['FOSAY_WALLET_FILE'] ?? '~/.fosay/wallet.json');
}

/** Saves a pairing after checking it was made for this agent's key. */
export function savePairing(env: Env, p: Pairing, secret: string): string {
  if (keyInfo(secret).publicKeyHex !== p.agentPublicKey) {
    throw new FosayError('INVALID_INPUT', 'pairing code is for a different agent key');
  }
  const file = walletFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(p, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * Extra `:pay` rules from `FOSAY_ASSET_RULES`: comma-separated `<token C…>:<rule id>`,
 * e.g. `CEURC…:3,CXLM…:5`.
 */
export function parseAssetRules(value: string | undefined): AssetRule[] | undefined {
  if (!value?.trim()) return undefined;
  const rules = value.split(',').map((part) => {
    const [token, rule, ...rest] = part.trim().split(':');
    const payRule = Number(rule);
    if (
      !token ||
      !StrKey.isValidContract(token) ||
      !Number.isInteger(payRule) ||
      payRule < 0 ||
      rest.length
    ) {
      throw new FosayError(
        'INVALID_INPUT',
        `FOSAY_ASSET_RULES entry "${part.trim()}" is not <token C…>:<rule id>`,
      );
    }
    return { token, payRule };
  });
  if (new Set(rules.map((r) => r.token)).size !== rules.length) {
    throw new FosayError('INVALID_INPUT', 'FOSAY_ASSET_RULES lists a token twice');
  }
  return rules;
}

/**
 * Wallet + rules from env (`FOSAY_WALLET`, `FOSAY_PAY_RULE_ID`, `FOSAY_ASK_RULE_ID`, optional
 * `FOSAY_ASSET_RULES`) or the pairing file.
 */
export function loadIdentity(env: Env): AgentIdentity {
  const envAssets = parseAssetRules(env['FOSAY_ASSET_RULES']);
  if (env['FOSAY_WALLET']) {
    const payRule = Number(env['FOSAY_PAY_RULE_ID']);
    const askRule = Number(env['FOSAY_ASK_RULE_ID']);
    if (!Number.isInteger(payRule) || !Number.isInteger(askRule)) {
      throw new FosayError('INVALID_INPUT', 'FOSAY_PAY_RULE_ID and FOSAY_ASK_RULE_ID must be integers');
    }
    return { wallet: env['FOSAY_WALLET'], payRule, askRule, ...(envAssets ? { assets: envAssets } : {}) };
  }
  const file = walletFile(env);
  if (!fs.existsSync(file)) {
    throw new FosayError(
      'INVALID_INPUT',
      'agent is not paired: run `fosay-agent pair <code>` or set FOSAY_WALLET',
    );
  }
  const p = pairingSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  const assets = envAssets ?? p.assets;
  return { wallet: p.wallet, payRule: p.payRule, askRule: p.askRule, ...(assets ? { assets } : {}) };
}

export interface AgentRuntime {
  cfg: FosayConfig;
  agent: FosayAgent;
}

/** Builds a ready `FosayAgent` from the environment (config, key, pairing, relayer). */
export function loadAgentRuntime(env: Env): AgentRuntime {
  const cfg = loadConfigFromEnv(env);
  const secret = loadAgentSecret(env);
  const identity = loadIdentity(env);
  const api = env['FOSAY_API_URL'];
  const relayerUrl = env['FOSAY_RELAYER_URL'] ?? (api ? `${api.replace(/\/$/, '')}/relay` : undefined);
  const agent = new FosayAgent({ cfg, identity, secret, ...(relayerUrl ? { relayerUrl } : {}) });
  return { cfg, agent };
}
