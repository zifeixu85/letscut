import { t } from "../../core/i18n/index.ts";
import { baseLang, type CloneVendor } from "../../server/voices/types.ts";

/** The service a recording starts on: Chinese stays in China, any other language goes abroad; "" when none can be used. */
export function defaultVendor(vendors: readonly CloneVendor[], recordingLang: string): string {
  const open = vendors.filter((v) => !v.blocked);
  const abroad = baseLang(recordingLang) !== "zh";
  return (open.find((v) => v.abroad === abroad) ?? open[0])?.name ?? "";
}

/**
 * The service a clone would use: the user's pick, or the recording's default until there is one. A pick that can no
 * longer be used leaves nothing chosen: another service in its place could send the recording abroad without a word.
 */
export function chosenVendor(vendors: readonly CloneVendor[], picked: string, recordingLang: string): CloneVendor | undefined {
  const mine = vendors.find((v) => v.name === picked);
  if (mine) return mine.blocked ? undefined : mine;
  return vendors.find((v) => v.name === defaultVendor(vendors, recordingLang));
}

/** 「MiniMax · 130 积分 · 境内」, and why it cannot be chosen. */
export function vendorLabel(v: CloneVendor): string {
  return t("voices.vendorOption", { name: v.name, credits: v.credits ?? 0, abroad: Boolean(v.abroad), blocked: v.blocked ?? "" });
}
