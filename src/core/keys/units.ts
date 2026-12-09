/**
 * Own keys (自带 Key, docs/keys.md): the services bill the user directly, in their own money (US$ for all six). Inside
 * the app a price keeps travelling as a number in the platform's unit, so the card, the spending limits and the day's
 * total work unchanged; with own keys that number is the US$ estimate × CREDITS_PER_USD (1 积分 = ¥0.1, US$1 = ¥7.2,
 * the platform's own rates). Only the words differ: 「17.5 积分」 with the platform, 「约 $0.24」 with own keys.
 */

export const CREDITS_PER_USD = 72;

/** Where the cloud features are paid: the platform's credits, or the user's own keys at the services. */
export type CloudSource = "platform" | "keys";

export const usdToUnits = (usd: number): number => Math.round(usd * CREDITS_PER_USD * 100) / 100;
export const unitsToUsd = (units: number): number => units / CREDITS_PER_USD;

/** 「约 $0.24」: what a user pays the service, never a credit count. */
export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "约 $0";
  if (usd < 0.01) return "不到 $0.01";
  return `约 $${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`;
}

/** A price in the app's unit, as the user should read it for this source. */
export function formatCost(units: number, source: CloudSource): string {
  if (source === "keys") return formatUsd(unitsToUsd(units));
  return `${creditsNumber(units)} 积分`;
}

/** a credit amount as written: at most two decimals, no trailing zero (17.5, 3, 0.25) */
export function creditsNumber(units: number): string {
  const n = Math.round(units * 100) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, "");
}
