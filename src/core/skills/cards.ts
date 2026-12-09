/**
 * What the chat shows about Skills: the Skills a turn used, and the cards the AI can put in front of the
 * user — search results and an install review. The AI only proposes; installing and switching on stay the user's
 * clicks on these cards (src/web/skills/SkillChatCards.tsx).
 */

/** A Skill one turn read with read_skill. named = the user's message @-named it (else the AI picked it, 自动用). */
export interface SkillUse { id: string; name: string; named: boolean }

/** One search hit: a Skill we reviewed (recommended list) or a GitHub repository nobody here has looked at yet. */
export interface SkillLink {
  url: string;
  title: string;
  what: string;
  /** on the recommended list: read, MIT, pinned */
  reviewed: boolean;
  /** how to call it once installed (recommended only) */
  use?: string;
  license?: string;
  stars?: number;
  /** last push, YYYY-MM-DD */
  updated?: string;
}

export type SkillCard =
  | { kind: "search"; id: string; query: string; items: SkillLink[]; note?: string }
  | { kind: "install"; id: string; stagingId: string; source: string; names: string[] };

/** A card before the server gives it its id. */
export type SkillCardInput = { [K in SkillCard["kind"]]: Omit<Extract<SkillCard, { kind: K }>, "id"> }[SkillCard["kind"]];
