import { US } from "../../core/model.ts";
import { fmt, lang, t } from "../../core/i18n/index.ts";

/** 00:12.34 style for UI (seconds with centiseconds) */
export function tc(us: number): string {
  const s = Math.max(0, us) / US;
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${String(m).padStart(2, "0")}:${sec.toFixed(2).padStart(5, "0")}`;
}

/** short duration like 1:05 or 12.4s */
export function dur(us: number): string {
  const s = us / US;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  return `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}

export function ago(iso: string): string {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return t("common.justNow");
  if (d < 3600) return t("common.minutesAgo", { n: Math.floor(d / 60) });
  if (d < 86400) return t("common.hoursAgo", { n: Math.floor(d / 3600) });
  // Chinese: 「11月13日」; other languages: the system region's numbers (a Chinese region would otherwise write 月/日 into an English page)
  return lang() === "zh" ? new Date(iso).toLocaleDateString("zh-CN", { month: "short", day: "numeric" }) : fmt.date(iso, { month: "numeric", day: "numeric" });
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
