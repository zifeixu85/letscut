import type { Args, Key } from "../../core/i18n/index.ts";
import { diskFullText } from "./disk.ts";
import { hasParams, serverLang, wordsOf, type Params, type WordsLang } from "./words.ts";

/**
 * An error people will read (docs/requests/app-error.md): a key of the interface's tables and its parameters, so the
 * page shows it in its own language. `message` is for the log and for code that looks at what went wrong (a
 * program's stderr, a vendor's own words): with a `detail` it is that detail, otherwise the sentence in the server's
 * language. What people see always comes from the key: `userText()`.
 */

export interface AppErrorOptions {
  /** HTTP status when it reaches a route; 400 by default */
  status?: number;
  /** what only the log should have: stderr, paths, a vendor's reply */
  detail?: string;
  cause?: unknown;
}

type Rest<K extends Key> = Args<K> extends [params: infer P] ? [params: P, opts?: AppErrorOptions] : [opts?: AppErrorOptions];

export class AppError<K extends Key = Key> extends Error {
  readonly key: K;
  readonly params?: Params;
  readonly status: number;
  readonly detail?: string;

  constructor(key: K, ...rest: Rest<K>) {
    const takesParams = hasParams(key);
    const params = (takesParams ? rest[0] : undefined) as Params | undefined;
    const opts = ((takesParams ? rest[1] : rest[0]) ?? {}) as AppErrorOptions;
    super(opts.detail ?? wordsOf(serverLang(), key, params), opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "AppError";
    this.key = key;
    if (params) this.params = params;
    this.status = opts.status ?? 400;
    if (opts.detail !== undefined) this.detail = opts.detail;
  }

  /** the sentence in `lang` */
  text(lang: WordsLang = serverLang()): string {
    return wordsOf(lang, this.key, this.params);
  }
}

/**
 * An error of its own kind that keeps its own `code` for programs (a platform's or a Key service's: the page checks
 * `price_changed`) and carries the table words people read next to it.
 */
export interface WithWords { words?: { key: string; params?: Params } }

/** the key and parameters an error is shown with, when it has them (a full disk counts, whatever said it) */
export function errorWords(e: unknown): { key: Key; params?: Params } | null {
  if (e instanceof AppError) return { key: e.key, ...(e.params ? { params: e.params } : {}) };
  const own = e instanceof Error ? (e as Error & WithWords).words : undefined;
  if (own && typeof own.key === "string") return { key: own.key as Key, ...(own.params ? { params: own.params } : {}) };
  if (diskFullText(e)) return { key: "errors.diskFull" };
  return null;
}

/** what a person reads about `e`: the key's sentence, or for an error without one its own message */
export function userText(e: unknown, lang: WordsLang = serverLang()): string {
  const w = errorWords(e);
  if (w) return wordsOf(lang, w.key, w.params);
  return e instanceof Error ? e.message : String(e);
}
