import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT } from "../core/product.ts";
import type { Unsure } from "../core/usage-cost.ts";
import { codexApiUsd } from "./api-prices.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * What a project has consumed, kept in <project>/usage.jsonl (append-only, one entry per line):
 * - agent: a Codex / Claude conversation turn or a small AI call (caption advice …), in tokens; Claude also
 *   reports what it would cost at API prices (usd, an estimate: a subscription is not billed per token). Over a
 *   resumed conversation that report is a running total, so 对话 entries keep it in runningUsd and usd is the turn's part.
 *   Codex reports no price: summarize works its API 费用 out from the tokens (api-prices.ts), so a new price reaches old entries
 * - voice: AI voiceover, in yuan (the voice service bills per character), or in credits when read with a platform
 *   voice (配音中心)
 * - generate: 平台 video / image / music generation and 照片说话, in credits (1 元 = 10 积分)
 * Every paid call goes here: the project's folder when it made that project, the
 * session's folder for work a whole batch shares, DATA_ROOT for what belongs to no video (a paid listen, a clone).
 * Local work (speech recognition, enhancement, synthesized music, motion graphics, exports) is free and not listed.
 */
export interface UsageEntry {
  at: string;
  kind: "agent" | "voice" | "generate";
  /** codex / claude, the voice service, the platform */
  source: string;
  model?: string;
  /** all input tokens, cached ones included */
  input?: number;
  cached?: number;
  output?: number;
  /** Claude: what this entry alone would cost at API prices. Codex entries have none, see codexApiUsd */
  usd?: number;
  /**
   * Claude 对话: the conversation's total when this turn ended, as Claude reported it (it counts per session, and goes
   * on over --resume). Older entries have none and held that total in usd; readUsage gives them both fields.
   */
  runningUsd?: number;
  yuan?: number;
  credits?: number;
  /** paid with the user's own key at the service (docs/keys.md): the amount is in usd, there are no credits */
  paidBy?: "keys";
  /** what it was: 对话 / 字幕建议 / a generated asset id … */
  label?: string;
  /** a generated asset is counted once even when the same request returns it again */
  ref?: string;
  turnId?: string;
  /** voice: the voice it was read in (Spoken.voiceName); older entries have none, and were all 「我的声音」 */
  voiceName?: string;
  /** generate: what was made; older entries have none */
  what?: SpendWhat;
  /** how long the result is, for services billed by the second */
  seconds?: number;
}

export type SpendWhat = "video" | "image" | "music" | "talking";

/** One line of 「这条视频花在哪」: a service and model, in its own unit. */
export interface SpendLine {
  what: SpendWhat | "voice" | "generate";
  model: string;
  count: number;
  seconds: number;
  credits: number;
  yuan: number;
  /** of these, what the service never confirmed; only when there is some */
  unsure?: Unsure;
}

export interface UsageSummary {
  since: string | null;
  agent: {
    turns: number; input: number; cached: number; output: number;
    /** API 费用: what all these tokens would cost at API prices. Nobody is billed this: it is for pricing outside a subscription */
    usd: number;
    /** turns with tokens but no price, so not in usd; only when there are some */
    unpriced?: number;
    models: Array<{ model: string; turns: number; tokens: number }>;
  };
  /** credits only when some voiceover was read with a platform voice */
  voice: { count: number; yuan: number; credits?: number };
  generate: { count: number; credits: number; yuan: number };
  /** generations, voices and talking photos paid with the user's own keys (docs/keys.md): API 费用 in US$; only when some */
  ownKeys?: { count: number; usd: number };
  /** everything paid, by service and model, biggest first */
  spend: SpendLine[];
}

const FILE = "usage.jsonl";
/** in a conversation's agent folder: Claude's latest total for each session that ran there */
const TOTALS = ".claude-totals.json";
/** an entry's label for a turn of the conversation; everything else Claude does here is a single call */
export const CHAT_LABEL = "对话";
/** how an entry's label says the service never answered */
const UNSURE_MARK = "可能已扣费";
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
/** enough for a turn's dollars, and short of the noise in subtracting two totals */
const USD_DIGITS = 8;

export async function recordUsage(projectDir: string, entry: Omit<UsageEntry, "at"> & { at?: string }): Promise<void> {
  await appendFile(join(projectDir, FILE), `${JSON.stringify({ at: new Date().toISOString(), ...(await ownKeysEntry(entry)) })}\n`);
}

/**
 * With own keys (docs/keys.md) a generation, voice or talking photo is paid at the service, not in credits: the
 * amount the callers pass in the app's unit is kept as its US$ (API 费用) instead, so 「AI 消耗」 never shows credits
 * that nobody paid.
 */
async function ownKeysEntry<T extends Omit<UsageEntry, "at"> & { at?: string }>(entry: T): Promise<T> {
  if (!entry.credits || entry.kind === "agent") return entry;
  const { cloudSource } = await import("./generate/client.ts");
  if ((await cloudSource().catch(() => "platform")) !== "keys") return entry;
  const { unitsToUsd } = await import("../core/keys/units.ts");
  const { credits, ...rest } = entry;
  return { ...rest, usd: round((rest.usd ?? 0) + unitsToUsd(credits), USD_DIGITS), paidBy: "keys" } as T;
}

export async function readUsage(projectDir: string): Promise<UsageEntry[]> {
  let text = "";
  try { text = await readFile(join(projectDir, FILE), "utf8"); } catch { return []; }
  const out: UsageEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as UsageEntry); } catch { /* a line cut short by a crash */ }
  }
  return withTurnAmounts(out);
}

/**
 * Older 对话 entries hold Claude's running total in usd: each turn's part is what it grew by, and a lower total is a
 * new conversation. They keep that total in runningUsd, so an entry copied to another ledger is not worked out twice.
 * The ledger file is left as it is.
 */
function withTurnAmounts(entries: readonly UsageEntry[]): UsageEntry[] {
  let before = 0;
  return entries.map((e) => {
    if (e.kind !== "agent" || e.source !== "claude" || e.label !== CHAT_LABEL || !e.usd || e.runningUsd !== undefined) return e;
    const usd = e.usd >= before ? round(e.usd - before, USD_DIGITS) : e.usd;
    before = e.usd;
    return { ...e, usd, runningUsd: e.usd };
  });
}

/** One finished Claude turn, as claudeTurnUsd needs it. */
export interface ClaudeTurn {
  /** the conversation's total after this turn */
  total: number;
  /** the session it reported that for, and the one the turn went on with (none for a new conversation) */
  session?: string;
  resumed?: string;
  /** the conversation's folder: it keeps it wherever it is handed over, as Claude keeps the total */
  agentDir: string;
  /** when that folder has no total yet: the conversation's earlier turns, and the ledgers they may be in */
  turnIds: readonly string[];
  ledgers: readonly string[];
}

async function readTotals(agentDir: string): Promise<Record<string, number>> {
  try { return JSON.parse(await readFile(join(agentDir, TOTALS), "utf8")) as Record<string, number>; } catch { return {}; }
}

/** The conversation's total as its last ledger entry has it: a conversation from before the folder kept one. */
async function totalInLedgers(t: ClaudeTurn): Promise<number> {
  const ids = new Set(t.turnIds);
  const own = (await Promise.all(t.ledgers.map(readUsage))).flat().filter((e) => e.runningUsd !== undefined && e.turnId && ids.has(e.turnId));
  return Math.max(0, ...own.map((e) => e.runningUsd!));
}

/** What a Claude turn added, and the new total noted for the next turn. A total that fell started over. */
export async function claudeTurnUsd(t: ClaudeTurn): Promise<number> {
  const totals = await readTotals(t.agentDir);
  const before = !t.resumed ? 0 : totals[t.resumed] ?? await totalInLedgers(t);
  const session = t.session ?? t.resumed;
  if (session) await writeAtomic(join(t.agentDir, TOTALS), JSON.stringify({ ...totals, [session]: t.total }));
  return t.total >= before ? round(t.total - before, USD_DIGITS) : t.total;
}

function addSpend(lines: Map<string, SpendLine>, e: UsageEntry): void {
  const what = e.what ?? (e.kind === "voice" ? "voice" : "generate");
  const model = e.model || e.source;
  const key = `${what}|${model}`;
  const l = lines.get(key) ?? { what, model, count: 0, seconds: 0, credits: 0, yuan: 0 };
  const was = l.unsure ?? { count: 0, credits: 0, yuan: 0 };
  const unsure = e.label?.includes(UNSURE_MARK) ? { unsure: { count: was.count + 1, credits: was.credits + (e.credits ?? 0), yuan: was.yuan + (e.yuan ?? 0) } } : {};
  lines.set(key, { ...l, count: l.count + 1, seconds: l.seconds + (e.seconds ?? 0), credits: l.credits + (e.credits ?? 0), yuan: l.yuan + (e.yuan ?? 0), ...unsure });
}

export function summarize(entries: readonly UsageEntry[]): UsageSummary {
  const s: UsageSummary = { since: entries[0]?.at ?? null, agent: { turns: 0, input: 0, cached: 0, output: 0, usd: 0, models: [] }, voice: { count: 0, yuan: 0 }, generate: { count: 0, credits: 0, yuan: 0 }, spend: [] };
  const lines = new Map<string, SpendLine>();
  const models = new Map<string, { turns: number; tokens: number }>();
  const refs = new Set<string>();
  for (const e of entries) {
    if (e.ref) {
      if (refs.has(e.ref)) continue;
      refs.add(e.ref);
    }
    if (e.kind === "agent") {
      s.agent.turns += 1;
      s.agent.input += e.input ?? 0;
      s.agent.cached += e.cached ?? 0;
      s.agent.output += e.output ?? 0;
      const usd = e.usd ?? (e.source === "codex" ? codexApiUsd(e.model, e) : null);
      s.agent.usd += usd ?? 0;
      if (usd === null) s.agent.unpriced = (s.agent.unpriced ?? 0) + 1;
      const key = e.model || e.source;
      const m = models.get(key) ?? { turns: 0, tokens: 0 };
      models.set(key, { turns: m.turns + 1, tokens: m.tokens + (e.input ?? 0) + (e.output ?? 0) });
    } else if (e.paidBy === "keys") {
      s.ownKeys = { count: (s.ownKeys?.count ?? 0) + 1, usd: (s.ownKeys?.usd ?? 0) + (e.usd ?? 0) };
      continue;
    } else if (e.kind === "voice") {
      s.voice.count += 1;
      s.voice.yuan += e.yuan ?? 0;
      if (e.credits) s.voice.credits = (s.voice.credits ?? 0) + e.credits;
    } else {
      s.generate.count += 1;
      s.generate.credits += e.credits ?? 0;
    }
    if (e.kind !== "agent") addSpend(lines, e);
  }
  s.agent.usd = round(s.agent.usd);
  if (s.ownKeys) s.ownKeys.usd = round(s.ownKeys.usd);
  s.voice.yuan = round(s.voice.yuan);
  if (s.voice.credits !== undefined) s.voice.credits = round(s.voice.credits, 2);
  s.generate.credits = round(s.generate.credits, 2);
  s.generate.yuan = round(s.generate.credits / 10, 2);
  s.spend = [...lines.values()].map((l) => ({ ...l, seconds: round(l.seconds, 2), credits: round(l.credits, 2), yuan: round(l.yuan) })).sort((a, b) => b.credits + b.yuan * 10 - a.credits - a.yuan * 10);
  s.agent.models = [...models].map(([model, m]) => ({ model, ...m })).sort((a, b) => b.tokens - a.tokens);
  return s;
}

export async function usageSummary(projectDir: string): Promise<UsageSummary> {
  return summarize(await readUsage(projectDir));
}

/** Codex `turn.completed` usage: input includes the cached part, and output the reasoning. */
export function codexTokens(u: Record<string, unknown> | undefined): Pick<UsageEntry, "input" | "cached" | "output"> | null {
  if (!u) return null;
  const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
  return { input: n("input_tokens"), cached: n("cached_input_tokens"), output: n("output_tokens") };
}

/** Claude `result` usage: input_tokens excludes cache reads and writes, so they are added in. */
export function claudeTokens(u: Record<string, unknown> | undefined): Pick<UsageEntry, "input" | "cached" | "output"> | null {
  if (!u) return null;
  const n = (k: string) => (typeof u[k] === "number" ? (u[k] as number) : 0);
  return { input: n("input_tokens") + n("cache_creation_input_tokens") + n("cache_read_input_tokens"), cached: n("cache_read_input_tokens"), output: n("output_tokens") };
}

/**
 * What a tool call that the AI made cost, read from its result (the JSON text the aicut tools return): a platform
 * generation reports the credits it was billed with its assetId (directly, or inside a finished wait_job). An estimate
 * (estimateId) costs nothing. A voiceover records its own cost where it is made (create_voiceover), so it is not read
 * here. Null when the call cost nothing.
 */
export function toolCost(tool: string, resultText: string): Omit<UsageEntry, "at"> | null {
  let r: unknown;
  try { r = JSON.parse(resultText); } catch { return null; }
  const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
  const top = obj(r);
  if (!top) return null;
  const inner = obj(top.result) ?? top;
  const name = tool.replace(/^mcp__aicut__/, "").replace(/^aicut\./, "");
  if (typeof inner.credits === "number" && inner.credits > 0 && typeof inner.assetId === "string" && !("estimateId" in inner)) {
    return { kind: "generate", source: PRODUCT.platform.nameZh, model: typeof inner.model === "string" ? inner.model : undefined, credits: inner.credits, ref: `asset:${inner.assetId}`, label: name };
  }
  return null;
}
