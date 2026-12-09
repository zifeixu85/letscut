import type { GenItem, GenVoice } from "../../core/generate/plan.ts";
import { fmt, t } from "../../core/i18n/index.ts";
import { approxCost, cost } from "../keys/cost.ts";

/**
 * Prices of lines read by a paid voice (配音确认卡): 我的声音 is paid in 元 at its service, kept on the card as 积分
 * (1 元 = 10 积分, the platform's rate, so it counts in the same limits and allowance) and shown in 元; a platform voice
 * is shown like any generation, through keys/cost.ts.
 */

/** 1 元 = 10 积分 */
const PER_YUAN = 10;

export const yuanText = (units: number): string => t("generate.yuan", { amount: fmt.num(units / PER_YUAN, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });

/** Every item is a line to read (a card of voiceovers says 句, 配, 不配). */
export const allVoice = (items: readonly Pick<GenItem, "kind">[]): boolean => items.length > 0 && items.every((i) => i.kind === "voice");

/** Every item is read by 我的声音: its money is 元. */
export const inYuan = (items: readonly Pick<GenItem, "kind" | "voice">[]): boolean => allVoice(items) && items.every((i) => i.voice?.yuan !== undefined);

/** A card's (or a task row's) money: 元 for 我的声音's lines, the app's unit otherwise. */
export const moneyOf = (items: readonly Pick<GenItem, "kind" | "voice">[], units: number): string => (inYuan(items) ? yuanText(units) : cost(units));

/** One line's price on the card: nothing for a line read before, 元 for 我的声音, about so much for a platform voice. */
export function linePrice(v: GenVoice | undefined, credits: number | null): string {
  if (credits === null) return "—";
  if (v?.cached || credits === 0) return t("generate.price.free");
  return v?.yuan !== undefined ? yuanText(credits) : approxCost(credits);
}
