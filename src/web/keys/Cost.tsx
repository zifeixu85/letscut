import { creditsNumber } from "../../core/keys/units.ts";
import { t } from "../../core/i18n/index.ts";
import { cost, costSource } from "./cost.ts";

/**
 * A price inside a sentence, laid out the way each source has always read (docs/keys.md): with the platform exactly as
 * before (「<b>17.5</b>积分」, 「约 <b>17.5</b> 积分」), with own keys 「<b>约 $0.24</b>」. null shows 「—」.
 */
export function Cost({ units, approx = false }: { units: number | null | undefined; approx?: boolean }) {
  const none = units === null || units === undefined;
  if (costSource() === "keys") return <b>{none ? "—" : cost(units)}</b>;
  const n = none ? "—" : creditsNumber(units);
  const count = none ? 2 : units;
  return approx ? <>{t("keys.approxBefore")}<b>{n}</b>{t("keys.creditsAfterLoose", { count })}</> : <><b>{n}</b>{t("keys.creditsAfterTight", { count })}</>;
}
