import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { AppError, errorWords } from "./app-error.ts";
import { requestLang, wordsOf, type Params, type WordsLang } from "./words.ts";

/**
 * How a route's failure is answered (`app.onError`, docs/requests/app-error.md). The body is always
 * `{ error, code?, params? }`: `error` is a sentence in the asking page's language, `code` the table key the page
 * can look up itself. Every failure leaves one line in the log (logs/server.log); an unforeseen one leaves its stack,
 * under the same ref the person sees.
 *
 * - AppError: its key, its status.
 * - A full disk, whatever said it: errors.diskFull, 507.
 * - A body that is not JSON or not the expected shape (zod): errors.badRequest, 400; where it was wrong goes to the log.
 * - An older error written in Chinese for people: its message as it is, 400, until its module moves to AppError.
 * - Anything else (a programming error, a library's English): errors.internal with a ref, 500.
 */

export interface ErrorBody { error: string; code?: string; params?: Params }
export interface ErrorReply { status: number; body: ErrorBody }

const CJK = /[㐀-鿿]/;

/** six characters to find the stack in the log */
export const newRef = (): string => randomBytes(4).toString("hex").slice(0, 6).toUpperCase();

function zodWhere(e: ZodError): string {
  return e.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(根)"}：${i.message}`).join("；");
}

function oneLine(s: string, max = 600): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function errorReply(err: unknown, lang: WordsLang, where: string, log: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): ErrorReply {
  const reply = (status: number, key: string, params?: Params): ErrorReply => ({ status, body: { error: wordsOf(lang, key, params), code: key, ...(params ? { params } : {}) } });

  if (err instanceof AppError) {
    log(`[接口出错] ${where} ${err.status} ${err.key}${err.detail ? `：${oneLine(err.detail)}` : ""}`);
    return reply(err.status, err.key, err.params);
  }
  const words = errorWords(err);
  if (words) {
    log(`[接口出错] ${where} 507 ${words.key}：${oneLine(err instanceof Error ? err.message : String(err))}`);
    return reply(507, words.key, words.params);
  }
  if (err instanceof ZodError) {
    log(`[接口出错] ${where} 400 errors.badRequest：${oneLine(zodWhere(err))}`);
    return reply(400, "errors.badRequest");
  }
  if (err instanceof SyntaxError && /JSON/i.test(err.message)) {
    log(`[接口出错] ${where} 400 errors.badRequest：正文不是 JSON（${oneLine(err.message, 200)}）`);
    return reply(400, "errors.badRequest");
  }
  const message = err instanceof Error ? err.message : String(err);
  if (CJK.test(message)) {
    log(`[接口出错] ${where} 400 ${oneLine(message)}`);
    return { status: 400, body: { error: message } };
  }
  const ref = newRef();
  log(`[接口出错] ${where} 500 errors.internal 编号 ${ref}\n${err instanceof Error ? err.stack ?? message : message}`);
  return reply(500, "errors.internal", { ref });
}

/**
 * A route that says no on its own (not by throwing): the sentence in the asking page's language and its key as `code`,
 * the same body app.onError gives. Works on an app without onError too (a module's routes mounted alone in a test).
 * `extra` adds fields the page reads, and may set its own `code` where the page already checks one (`talk_running`).
 */
export function refuse(c: Context, key: string, status: ContentfulStatusCode, params?: Params, extra: Record<string, unknown> = {}): Response {
  return c.json({ error: wordsOf(requestLang(c.req.header("x-aicut-lang")), key, params), code: key, ...(params ? { params } : {}), ...extra }, status);
}
