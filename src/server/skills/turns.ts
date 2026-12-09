import { nanoid } from "nanoid";
import type { SkillCard, SkillCardInput, SkillUse } from "../../core/skills/cards.ts";
import { mentionedTokens } from "../../core/skills/mention.ts";

/**
 * Skills per in-app chat turn: which ones the user's message @-named (read_skill's gate for 点名才用), which ones the
 * turn read, and the Skill cards it showed. The reply carries the last two (skillsUsed, skillCards) so the chat can
 * show them; the server records them, not the AI's own words.
 */

/** The chat's side (src/server/agent.ts): put fields on the reply of a turn, live or just finished. */
export interface SkillHub { attach(projectId: string, patch: Record<string, unknown>, turnId?: string): boolean }

interface Turn { named: Set<string>; used: SkillUse[]; cards: SkillCard[] }

const KEEP = 100;
const turns = new Map<string, Turn>();
let hub: SkillHub | null = null;

export function connectSkillHub(h: SkillHub): void { hub = h; }

function turn(turnId: string): Turn {
  let t = turns.get(turnId);
  if (!t) {
    t = { named: new Set(), used: [], cards: [] };
    turns.set(turnId, t);
    while (turns.size > KEEP) turns.delete(turns.keys().next().value!);
  }
  return t;
}

/** A turn starts: remember the Skills its message names (only ids that exist; matched without case). */
export function startTurn(turnId: string, text: string, ids: string[]): string[] {
  const lower = new Map(ids.map((id) => [id.toLowerCase(), id]));
  const named = mentionedTokens(text).map((t) => lower.get(t.toLowerCase())).filter((x): x is string => Boolean(x));
  turn(turnId).named = new Set(named);
  return named;
}

/** Did this turn's message @-name the Skill? */
export const namedIn = (turnId: string, id: string): boolean => turns.get(turnId)?.named.has(id) ?? false;

/** read_skill ran in a turn: the reply's 「用了 Skill」 line gets it (once per Skill). */
export function noteRead(turnId: string, s: { id: string; name: string }): void {
  const t = turn(turnId);
  if (t.used.some((u) => u.id === s.id)) return;
  t.used = [...t.used, { id: s.id, name: s.name, named: t.named.has(s.id) }];
  hub?.attach("", { skillsUsed: t.used }, turnId);
}

/** Show a Skill card under the turn's reply; false when there is no in-app reply to put it on (plugin host). */
export function showCard(turnId: string | undefined, card: SkillCardInput): boolean {
  if (!turnId || !hub) return false;
  const t = turn(turnId);
  const next = [...t.cards, { ...card, id: `skc_${nanoid(8)}` } as SkillCard];
  if (!hub.attach("", { skillCards: next }, turnId)) return false;
  t.cards = next;
  return true;
}
