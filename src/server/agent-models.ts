import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CLAUDE_ALIASES, CLAUDE_KNOWN, FAKE_MODEL, modelName, type ModelList, type ModelOption } from "../core/agent-models.ts";
import { DATA_ROOT } from "./config.ts";
import { agentEnv, resolveBinary, runAgentCli, type AgentId } from "./runtimes.ts";
import { userCodexModel } from "./services.ts";
import { codexHome } from "./settings.ts";
import { writeAtomic } from "./base/json-file.ts";

/**
 * Which models each local AI can run (so a new model of each agent shows up without a release).
 * One small adapter per AI, each read in this order: the AI's own list → the list read last time → its aliases and the
 * ids known or seen in turns → (on the page) a model the user types. Codex keeps its own list; Claude Code has none we
 * can read, so it offers its aliases and the ids in CLAUDE_KNOWN (src/core/agent-models.ts, kept by hand). What a Claude
 * alias really ran as is read from the turn's init message and kept per Claude Code version, so a new version of Claude
 * Code starts afresh. Nothing here sends a prompt to find out (one costs about a dollar).
 */

export interface AgentModels {
  models: ModelOption[];
  /** what runs when nothing is chosen, when the AI says so */
  default?: string;
  /** what the default ran as last time (Claude) */
  defaultNow?: string;
}

export interface AgentModelAdapter {
  id: AgentId;
  models(): Promise<AgentModels>;
}

/** What was read before, in the app's data folder. */
interface Saved {
  claude?: {
    /** the Claude Code version the aliases were read on */
    version?: string;
    /** alias (or "" for the default) → the id it ran as */
    resolved: Record<string, string>;
    /** ids that ran in turns (a model newer than the known ones shows up once it has run) */
    seen: string[];
  };
  codex?: { list: ModelOption[] };
}

const file = () => join(DATA_ROOT, "agent-models.json");

async function load(): Promise<Saved> {
  try { return JSON.parse(await readFile(file(), "utf8")) as Saved; } catch { return {}; }
}

let writing: Promise<unknown> = Promise.resolve();
/** Change what was read, one change at a time. */
function change(fn: (s: Saved) => Saved): Promise<void> {
  const next = writing.then(async () => {
    const s = fn(await load());
    await mkdir(dirname(file()), { recursive: true });
    await writeAtomic(file(), JSON.stringify(s, null, 1));
  });
  writing = next.catch((e: unknown) => console.error("agent models not saved", e));
  return next;
}

/** The version number of a Claude Code version line: "2.1.316 (Claude Code)" → 2.1.316. */
export const versionOf = (text: string | undefined): string | undefined => /\d+\.\d+\.\d+/.exec(text ?? "")?.[0];

let installed: { at: number; version?: string } | null = null;
/** The installed Claude Code's version (asked at most once a minute; its --version sends nothing). */
async function claudeVersion(): Promise<string | undefined> {
  if (installed && Date.now() - installed.at < 60_000) return installed.version;
  const bin = await resolveBinary("claude").catch(() => undefined);
  const r = bin ? await runAgentCli(bin, ["--version"], { env: agentEnv(bin), check: false, signal: AbortSignal.timeout(10_000) }).catch(() => null) : null;
  installed = { at: Date.now(), version: r?.code === 0 ? versionOf(r.stdout) : undefined };
  return installed.version;
}

/** For tests: forget the version asked. */
export const forgetClaudeVersion = (): void => { installed = null; };

/** Codex: its own list (models_cache.json in its folder, kept up to date by Codex), else the one read last time. */
export const codexModels: AgentModelAdapter = {
  id: "codex",
  async models() {
    let live: ModelOption[] | null = null;
    try {
      const cache = JSON.parse(readFileSync(join(codexHome(), "models_cache.json"), "utf8")) as { models?: Array<{ slug: string; display_name?: string; visibility?: string }> };
      // names only: the cache's own descriptions are not shown
      live = (cache.models ?? []).filter((m) => m.visibility !== "hide").map((m) => ({ id: m.slug, name: m.display_name ?? modelName(m.slug) }));
    } catch { /* no cache yet */ }
    const saved = await load();
    if (live?.length && JSON.stringify(live) !== JSON.stringify(saved.codex?.list)) await change((s) => ({ ...s, codex: { list: live! } })).catch(() => {});
    const def = userCodexModel();
    return { models: live?.length ? live : saved.codex?.list ?? [], ...(def ? { default: def } : {}) };
  },
};

/** The Claude options: the aliases (with what they ran as), then the known and seen ids. */
export function claudeFallback(resolved: Record<string, string>, seen: readonly string[]): ModelOption[] {
  const aliases = CLAUDE_ALIASES.map((a): ModelOption => ({ id: a, name: modelName(a), alias: true, ...(resolved[a] ? { now: resolved[a] } : {}) }));
  const ids = [...new Set([...CLAUDE_KNOWN, ...seen])].filter((id) => !(CLAUDE_ALIASES as readonly string[]).includes(id));
  return [...aliases, ...ids.map((id) => ({ id, name: modelName(id) }))];
}

/** Claude Code: its aliases (with what they ran as on this version) and the known and seen ids. */
export const claudeModels: AgentModelAdapter = {
  id: "claude",
  async models() {
    const version = await claudeVersion();
    const saved = (await load()).claude;
    // another Claude Code version may point its aliases elsewhere: what was read on the old one no longer holds
    const stale = Boolean(saved?.version && version && saved.version !== version);
    if (stale) await change((s) => ({ ...s, claude: { version, resolved: {}, seen: s.claude?.seen ?? [] } })).catch(() => {});
    const resolved = stale ? {} : saved?.resolved ?? {};
    return { models: claudeFallback(resolved, saved?.seen ?? []), ...(resolved[""] ? { defaultNow: resolved[""] } : {}) };
  },
};

export const ADAPTERS: Readonly<Record<AgentId, AgentModelAdapter>> = { codex: codexModels, claude: claudeModels };

/** The chat dropdown's lists, every AI read the same way. */
export async function listAgentModels(): Promise<ModelList> {
  const [codex, claude] = await Promise.all([ADAPTERS.codex.models(), ADAPTERS.claude.models()]);
  return {
    codex: codex.models, claude: claude.models,
    ...(codex.default ? { codexDefault: codex.default } : {}), ...(claude.defaultNow ? { claudeDefaultNow: claude.defaultNow } : {}),
  };
}

/**
 * A Claude turn has started: the model it was asked for ("" for the default) and the one its init message says it runs,
 * on which Claude Code version. An alias is remembered as pointing there; the id is remembered as seen.
 */
export function noteClaudeTurn(asked: string, model: string, version?: string): Promise<void> {
  // the dev folders' stand-in is not a model to offer, and says nothing of where aliases point
  if (model === FAKE_MODEL) return Promise.resolve();
  const v = versionOf(version);
  const alias = asked === "" || (CLAUDE_ALIASES as readonly string[]).includes(asked);
  return change((s) => {
    const was = s.claude;
    const same = !v || !was?.version || was.version === v;
    const resolved = { ...(same ? was?.resolved ?? {} : {}), ...(alias ? { [asked]: model } : {}) };
    const seen = was?.seen.includes(model) ? was.seen : [...(was?.seen ?? []), model].slice(-20);
    return { ...s, claude: { version: v ?? was?.version, resolved, seen } };
  });
}

/** Whether a file of read lists exists (tests). */
export const savedExists = (): boolean => existsSync(file());
