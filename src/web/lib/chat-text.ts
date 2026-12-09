/**
 * Parsing for the chat's Markdown (pure, no DOM): links, bare web addresses, **bold**, `code`, timeline
 * timestamps and "1.2–3.4 秒" ranges. Timestamps never match inside addresses or longer numbers
 * (127.0.0.1:4719 is not 1:47).
 */

const TIME = String.raw`(?<![\w.:/])\d{1,2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?![\d:])`;
/** between two times: a dash, 「至」「到」 (Chinese replies) or " to " (English replies) */
const DASH = String.raw`(?:\s*(?:–|—|-|~|～|至|到)\s*|\s+to\s+)`;
/** the unit after a seconds range: 「秒」 or English "seconds" / "sec" / "s" */
const SECS = String.raw`(?:秒|(?:seconds?|secs?|s)(?![A-Za-z]))`;
const LINK = String.raw`\[[^\]\n]+\]\((?:https?:\/\/|\/|~\/)[^)\s]+\)`;
const URL_BARE = String.raw`https?:\/\/[^\s<>()（）「」，。、]+`;
/** <https://…>: the Markdown way to write an address as a link; the brackets are not shown */
const URL_ANGLE = String.raw`<https?:\/\/[^\s<>]+>`;
export const TOKEN = new RegExp(
  String.raw`(${LINK}|${URL_ANGLE}|${URL_BARE}|\*\*[^*]+\*\*|\x60[^\x60]+\x60|(?:${TIME})(?:${DASH}(?:${TIME}))?|(?<![\w.])\d+(?:\.\d+)?${DASH}\d+(?:\.\d+)?\s*${SECS})`,
  "g",
);
export const LINK_PARTS = /^\[([^\]]+)\]\(([^)]+)\)$/;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type LinkTarget = { kind: "project"; projectId: string } | { kind: "media"; path: string } | { kind: "file"; path: string } | { kind: "web"; url: string };

/** What a link points at: a project in this app, media served by it, a file on this Mac, or the web. */
export function linkTarget(href: string): LinkTarget | null {
  if (href.startsWith("/Users/") || href.startsWith("~/")) return { kind: "file", path: href };
  let u: URL;
  try { u = new URL(href, "http://127.0.0.1"); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const local = href.startsWith("/") || LOCAL_HOSTS.has(u.hostname);
  if (local) {
    const project = u.searchParams.get("project");
    if (project && /^prj_[\w-]+$/.test(project)) return { kind: "project", projectId: project };
    if (/^\/media\/prj_[\w-]+\/[\w-]+$/.test(u.pathname)) return { kind: "media", path: u.pathname };
    if (href.startsWith("/")) return null;
  }
  return { kind: "web", url: u.href };
}

export const TIME_ONLY = new RegExp(String.raw`^(${TIME})(?:${DASH}(${TIME}))?$`);
export const SEC_RANGE = new RegExp(String.raw`^(\d+(?:\.\d+)?)${DASH}(\d+(?:\.\d+)?)\s*${SECS}$`);

/** "01:16" → 76s, "1:02:03.5" → 3723.5s */
export function parseClock(s: string): number {
  const parts = s.split(":").map(Number);
  return parts.reduce((acc, v) => acc * 60 + v, 0);
}


/**
 * A web address as short as it stays recognisable: the site and the last part of the path
 * (freesound.org/…/468407). The whole address is in the link's title and is what opens.
 */
export function shortUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  const host = u.host.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  if (!parts.length) return host;
  const last = decodeURIComponent(parts[parts.length - 1]!);
  const tail = last.length > 28 ? `${last.slice(0, 27)}…` : last;
  return parts.length === 1 ? `${host}/${tail}` : `${host}/…/${tail}`;
}

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/**
 * Cut text to a display width: a Chinese (or other wide) character counts 2, anything else 1. A cap by character count
 * cut English at a quarter of the room Chinese got (docs/i18n.md: no truncating by character count).
 */
export function clipWidth(text: string, width: number): { text: string; more: boolean } {
  const chars = [...text];
  let w = 0;
  let i = 0;
  for (; i < chars.length; i++) {
    w += WIDE.test(chars[i]!) ? 2 : 1;
    if (w > width) break;
  }
  return { text: chars.slice(0, i).join(""), more: i < chars.length };
}
