import { pluginsBriefText, skillsBriefText } from "../../core/skills/rules.ts";
import { blenderStatus } from "./blender/index.ts";
import { listSkills } from "./library.ts";
import { startTurn } from "./turns.ts";

/**
 * What the built-in chat's turn rules get from this module (src/server/agent.ts turnPrompt): the enabled Skills — the
 * ones this message @-names first — and the plugins this Mac has; "" when there are neither. With the turn, it also
 * records the @-named Skills for read_skill's 点名才用 gate.
 */
export async function skillsBrief(turn?: { text: string; turnId?: string }): Promise<string> {
  const [skills, blender] = await Promise.all([listSkills().catch(() => []), blenderStatus().catch(() => ({ installed: false }))]);
  const on = skills.filter((s) => s.enabled);
  const named = turn?.turnId ? startTurn(turn.turnId, turn.text, on.map((s) => s.id)) : [];
  return [skillsBriefText(on, named), pluginsBriefText(blender)].filter(Boolean).join("\n");
}
