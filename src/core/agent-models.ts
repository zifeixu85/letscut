/**
 * The local AI's models as the chat dropdown and the settings show them (下拉里只写模型名，不写评价；别名
 * 只写它现在实际指向哪个版本). Shared by the server (src/server/agent-models.ts) and the page.
 */

/** One model a local AI can run: the value passed to it, and its name. */
export interface ModelOption {
  /** what goes to `--model` / `-m` (an alias like `fable`, or a full id like `claude-fable-5-2`) */
  id: string;
  name: string;
  /** an alias that follows the AI's own pick of a version */
  alias?: boolean;
  /** the version this alias ran as on the installed AI, read from a turn (never guessed) */
  now?: string;
}

export interface ModelList {
  codex: ModelOption[];
  claude: ModelOption[];
  /** what Codex runs when nothing is chosen (its own config.toml) */
  codexDefault?: string;
  /** what Claude Code ran as when nothing was chosen, read from a turn */
  claudeDefaultNow?: string;
}

/** Claude Code's aliases offered in the dropdown (code.claude.com/docs/en/model-config). */
export const CLAUDE_ALIASES = ["opus", "sonnet", "haiku", "fable"] as const;

/**
 * 新模型出来改这里：the full Claude ids the dropdown offers. Claude Code gives no list we can read without shipping a
 * library whose license is not MIT-like (不打包), so this one is kept by hand (docs/workbenches.md「后端约定」).
 * A new model works before it is added: typed in 「自己填…」, or reached through an alias; once it has run in a turn it is
 * offered in the list too.
 */
export const CLAUDE_KNOWN = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2", "claude-fable-5-1"] as const;

const FAMILY: Record<string, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable" };
/** what the dev data folders' stand-in AI (scripts/fake-ai.mjs) says it runs */
export const FAKE_MODEL = "fake-ai";
const ALIAS_NAME: Record<string, string> = { ...FAMILY, best: "Best", opusplan: "Opus Plan", default: "默认", [FAKE_MODEL]: "假 AI" };

/**
 * A readable name for a model id the AI's own list does not name: claude-fable-5-2 → Fable 5.2, claude-haiku-4-5-20251001
 * → Haiku 4.5, opus[1m] → Opus (1M). Anything else stays as it is.
 */
export function modelName(id: string): string {
  const wide = id.endsWith("[1m]");
  const base = wide ? id.slice(0, -4) : id;
  const tail = wide ? " (1M)" : "";
  if (ALIAS_NAME[base]) return `${ALIAS_NAME[base]}${tail}`;
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(base);
  if (!m) return id;
  return `${FAMILY[m[1]!]} ${m[2]}${m[3] ? `.${m[3]}` : ""}${tail}`;
}

/** How the dropdown writes an option: 「Fable · 现在是 Fable 5.1」 for an alias that has run, else its name. */
export const optionLabel = (o: ModelOption): string => (o.alias && o.now ? `${o.name} · 现在是 ${modelName(o.now)}` : o.name);

/** The name of a chosen value: the list's own name, else a readable one. */
export const nameIn = (list: readonly ModelOption[], id: string): string => list.find((o) => o.id === id)?.name ?? modelName(id);
