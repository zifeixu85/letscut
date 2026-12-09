import type { ChatMessage } from "../lib/api.ts";
import type { BoardView } from "./api.ts";

/**
 * 分镜看法和左边对话之间要认的几件事（不碰页面的状态，测试直接调）：对话是不是在等用户回答、
 * 问方向的卡分镜是不是已经替用户答了、对话里刚选了哪个方向、右边选方向时在对话里说的那句话。
 */

/** 项目里分镜的样子，只取认方向要用的（项目里存的是未检查的原样） */
interface ChosenLike { chosen?: number; directions?: ReadonlyArray<{ name?: string }> }

const near = (a: string, b: string): boolean => Boolean(a && b) && (a === b || a.includes(b) || b.includes(a));

/**
 * 对话里一张选项卡问的是不是方向、分镜已经选了哪个（方向早就选了，旧项目里那张问方向的卡还亮着、能点）。
 * 卡上至少两个选项是分镜里现在的方向名（「我是没被看见的那颗」对得上「我是没被看见的那颗（大胆版）」），就当它问的是方向；
 * 分镜已经选了方向时，返回卡上对应那个选项（没有就是方向名），卡就算答过。
 */
export function chosenAnswer(storyboard: unknown, labels: readonly string[]): string | undefined {
  const sb = storyboard as ChosenLike | null | undefined;
  if (!sb || sb.chosen === undefined) return undefined;
  const names = (sb.directions ?? []).map((d) => d.name ?? "");
  const picked = names[sb.chosen];
  if (!picked) return undefined;
  if (labels.filter((l) => names.some((n) => near(l, n))).length < 2) return undefined;
  return labels.find((l) => near(l, picked)) ?? picked;
}

/** 对话是不是在等用户回答：最后一条是 AI 的、带选项（或方案、小样）、不是一镜到底；问方向的卡、分镜已经选了的不算 */
export function chatWaits(chat: readonly ChatMessage[], running: boolean, storyboard?: unknown): boolean {
  if (running) return true;
  const last = chat.at(-1);
  if (!last || last.role !== "assistant" || last.pending || last.flow === "auto") return false;
  if (last.choices) return chosenAnswer(storyboard, last.choices.options.map((o) => o.label)) === undefined;
  return Boolean(last.plan || last.sample);
}

/** 右边选方向时发的那句：带方向的名字，对话里的卡按名字标出选了哪个 */
export const chooseWords = (b: Pick<BoardView, "directions">, i: number): string => `用第 ${i + 1} 个方向「${b.directions[i]?.name ?? ""}」`;

/**
 * 对话里刚选了哪个方向、AI 还没接手（它要几秒到十几秒才调工具）：最后一条是用户说的、提到了某个方向的名字，
 * AI 在跑。右边先把那张卡标出来，不干等。
 */
export function pickedInChat(chat: readonly ChatMessage[], running: boolean, b: Pick<BoardView, "directions">): number | undefined {
  if (!running) return undefined;
  // the turn running now was started by the user's last words (the AI's reply to it is still pending)
  let i = chat.length - 1;
  while (i >= 0 && chat[i]!.role !== "user" && chat[i]!.pending) i--;
  const said = chat[i]?.role === "user" ? chat[i]!.text : "";
  const hits = b.directions.map((d, n) => (d.name && said.includes(d.name) ? n : -1)).filter((n) => n >= 0);
  return hits.length === 1 ? hits[0] : undefined;
}
