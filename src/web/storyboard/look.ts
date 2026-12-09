import type { Direction } from "../../core/storyboard/model.ts";

/**
 * 方向卡上那一行画风（「只有一个有写到黏土风格，其他没有写风格，很难判断出来是什么样的」）：
 * 风格名加一句大白话。大白话用代码动画会话给的 look（20 字以内，颜色、材质、空间）；老数据没有 look，
 * 截风格描述 world 的第一句。两样都没有就不出这一行（不留一个空的「画风」）。
 */

/** world 第一句，太长截短 */
const MAX = 28;
function firstSentence(text: string): string {
  const one = text.split(/[。；;！!？?\n]/)[0]!.trim();
  return one.length > MAX ? `${one.slice(0, MAX)}…` : one;
}

export interface LookLine { name: string; text: string; colors?: string[] }

export function lookOf(d: Pick<Direction, "style"> & { look?: unknown }): LookLine | null {
  const look = typeof d.look === "string" ? d.look.trim() : "";
  const text = look || firstSentence(d.style?.world ?? "");
  const name = (d.style?.name ?? "").trim();
  if (!text && !name) return null;
  const c = d.style?.colors;
  return { name, text, ...(c ? { colors: [c.bg, c.main, c.ink] } : {}) };
}
