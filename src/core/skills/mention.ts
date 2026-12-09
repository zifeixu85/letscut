/**
 * 「@」 in the chat box: type @ and pick a Skill or plugin by name instead of remembering it. Pure helpers for the
 * popup (src/web/skills/SkillMention.tsx); the AI reads `@id` in a message as the user naming that Skill (rules.ts).
 */

export interface MentionItem {
  /** what goes into the message after @ (a Skill's library id, or a plugin's name) */
  token: string;
  label: string;
  hint: string;
  /** asset = 本片资产（人物、场景、物品、风格）：AI 生成时带上它的图和描述 */
  kind: "skill" | "plugin" | "asset";
}

/** Before an @ that starts a mention: anything but what an e-mail address has there (Chinese text writes 「和@名字」). */
const EMAIL_BEFORE = /[A-Za-z0-9._%+-]/;

/** Every `@token` a message names (Skill ids are lower-case slugs; plugins like Blender keep their case), in order. */
export function mentionedTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/@([A-Za-z0-9][A-Za-z0-9-]{0,62})/g)) {
    const prev = m.index > 0 ? text[m.index - 1]! : "";
    if (EMAIL_BEFORE.test(prev)) continue;
    if (!out.includes(m[1]!)) out.push(m[1]!);
  }
  return out;
}

/** The @word being typed at the caret: from an @ that is not inside an e-mail address, up to the caret. */
export function findMention(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const prev = at > 0 ? before[at - 1]! : "";
  // an e-mail address or a word with @ in the middle is not a mention
  if (EMAIL_BEFORE.test(prev)) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\s/.test(query)) return null;
  return { start: at, query };
}

/** Items matching the typed query (name, token or hint, ignoring case); the ones starting with it first. */
export function matchMentions(items: MentionItem[], query: string): MentionItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  const hits = items.filter((i) => `${i.token} ${i.label} ${i.hint}`.toLowerCase().includes(q));
  const starts = (i: MentionItem) => i.token.toLowerCase().startsWith(q) || i.label.toLowerCase().startsWith(q);
  return [...hits.filter(starts), ...hits.filter((i) => !starts(i))];
}

/** Replace the @query being typed with `@token ` and say where the caret goes. */
export function applyMention(text: string, at: { start: number; query: string }, token: string): { text: string; caret: number } {
  const end = at.start + 1 + at.query.length;
  const insert = `@${token} `;
  const rest = text.slice(end).replace(/^ /, "");
  return { text: `${text.slice(0, at.start)}${insert}${rest}`, caret: at.start + insert.length };
}
