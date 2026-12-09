import { creditsNumber, formatCost, type CloudSource } from "../../core/keys/units.ts";
import { keysApi } from "./api.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * Prices as the user should read them (docs/keys.md): 「17.5 积分」 when the platform pays, 「约 $0.24」 when the
 * user's own key pays the service. The source is asked once when the page loads (App.tsx); it changes only when
 * the private build gains or loses its platform key, and a reload follows that.
 */

let source: CloudSource = "platform";
let asked: Promise<CloudSource> | null = null;

export function loadCostSource(): Promise<CloudSource> {
  asked ??= keysApi.edition().then((e) => (source = e.source)).catch(() => source);
  return asked;
}

export const costSource = (): CloudSource => source;

/** A price in the app's unit, worded for the current source. */
export const cost = (units: number): string => (source === "keys" ? formatCost(units, source) : t("keys.credits", { n: creditsNumber(units), count: units }));

/** 「积分」 or 「API 费用」: the word for what a limit or a total counts. */
export const costWord = (): string => (source === "keys" ? t("keys.costWordApi") : t("keys.costWordCredits"));

/** 「约 17.5 积分」 / 「约 $0.24」: an estimate, without saying 「约」 twice. */
export const approxCost = (units: number): string => (source === "keys" ? cost(units) : t("keys.approx", { cost: cost(units) }));
