/** The live demo's record of one run, and its Markdown rendering. */
export interface DemoStep {
  name: string;
  tx?: string;
  txs?: string[];
  [k: string]: unknown;
}

export interface DemoReport {
  at: string;
  network: 'testnet';
  steps: DemoStep[];
  ok: boolean;
  error?: string;
}

const explorer = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const short = (h: string) => `${h.slice(0, 8)}…`;

/** One row per step; every transaction links to Stellar Expert so anyone can check it. */
export function renderMarkdown(r: DemoReport): string {
  const rows = r.steps.map((s) => {
    const hashes = [...(s.tx ? [s.tx] : []), ...(s.txs ?? [])];
    const links = hashes.map((h) => `[${short(h)}](${explorer(h)})`).join(' ');
    return `| ✅ | ${s.name} | ${links || '–'} |`;
  });
  return [
    `### FOSAY live demo on ${r.network}: ${r.ok ? 'passed' : 'FAILED'}`,
    '',
    `Run at ${r.at}. Fresh wallet, agent and paid API on every run.`,
    '',
    '| | Step | Transactions |',
    '|---|---|---|',
    ...rows,
    ...(r.error ? [`| ❌ | ${r.error} | – |`] : []),
  ].join('\n');
}
