/**
 * What Codex's tokens would cost at OpenAI's API prices: the local agents' API 费用.
 * Claude Code reports this itself; Codex reports only tokens. A turn adds up many requests, so the ledger cannot see
 * which went over 272K input: every token is priced at the short-context rate, which can only read low.
 */
interface ApiPrice {
  input: number;
  cached: number;
  output: number;
}

/** Standard tier, US$ per 1M tokens, up to 272K input. developers.openai.com/api/docs/pricing, read 2026-11-04. */
const CODEX_PRICES: Readonly<Record<string, ApiPrice>> = {
  "gpt-6-astra": { input: 10, cached: 1, output: 50 },
  "gpt-6.1-sol": { input: 2, cached: 0.1, output: 10 },
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5 },
  "gpt-6-sol": { input: 2, cached: 0.2, output: 10 },
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5 },
  "gpt-5.6-sol": { input: 4, cached: 0.4, output: 20 },
  "gpt-5.6-terra": { input: 2, cached: 0.2, output: 12 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
};

const PER_MILLION = 1_000_000;

/** A Codex entry's API price in US$; null for a model not listed here. `input` includes the cached part. */
export function codexApiUsd(model: string | undefined, tokens: { input?: number; cached?: number; output?: number }): number | null {
  const price = model ? CODEX_PRICES[model] : undefined;
  if (!price) return null;
  const { input = 0, cached = 0, output = 0 } = tokens;
  return ((input - cached) * price.input + cached * price.cached + output * price.output) / PER_MILLION;
}
