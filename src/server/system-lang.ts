import { setSystemLang, type ServerLang } from "./base/words.ts";
import { run } from "./process.ts";

/**
 * The Mac's first preferred language, as the app window sees it, for the server's own sentences when the settings say
 * "system" (base/words.ts). Elsewhere, or when it cannot be read, the system locale.
 */
export async function learnSystemLang(): Promise<ServerLang> {
  const fromLocale = (): ServerLang => (Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("zh") ? "zh" : "en");
  let lang = fromLocale();
  if (process.platform === "darwin") {
    // unreadable (no defaults, timed out): the locale above stands
    const out = await run("defaults", ["read", "-g", "AppleLanguages"], { check: false, signal: AbortSignal.timeout(3000) }).catch(() => null);
    const first = out?.code === 0 ? /([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)/.exec(out.stdout)?.[1] : undefined;
    if (first) lang = first.toLowerCase().startsWith("zh") ? "zh" : "en";
  }
  setSystemLang(lang);
  return lang;
}
