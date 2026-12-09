import { z } from "zod";
import { normalizeHex } from "./color.ts";

/**
 * 品牌事实: what the AI may only use as it is, never make up:
 * logo files, brand colours, fonts, how names, titles and products are written, product screenshots. One set for all
 * projects, and each project may change items, hide items or add its own. Missing facts are asked for, never drawn
 * as a stand-in.
 */

const Id = z.string().min(1).max(40);
const Hex = z.string().refine((s) => normalizeHex(s) !== null, "颜色写成 #RRGGBB").transform((s) => normalizeHex(s)!);

export const FactColor = z.object({
  id: Id,
  /** 主色、底色、字幕… */
  name: z.string().min(1).max(20),
  hex: Hex,
  role: z.enum(["main", "accent", "background", "caption", "text", "other"]).default("other"),
  /** where it is used, for people reading it: 「标题、强调」 */
  use: z.string().max(40).default(""),
});
export type FactColor = z.infer<typeof FactColor>;

export const FactLogo = z.object({
  id: Id,
  /** a copy kept by the app (the person's own file is never changed) */
  file: z.string().min(1),
  /** the background it is made for */
  on: z.enum(["dark", "light", "any"]).default("any"),
  note: z.string().max(60).default(""),
});
export type FactLogo = z.infer<typeof FactLogo>;

export const FactFont = z.object({
  id: Id,
  role: z.enum(["title", "body", "other"]),
  family: z.string().min(1).max(60),
  weight: z.number().int().min(100).max(900).optional(),
  /** the font file, when it is not installed on this Mac */
  file: z.string().optional(),
});
export type FactFont = z.infer<typeof FactFont>;

export const FactName = z.object({
  id: Id,
  /** exactly how it is written */
  text: z.string().min(1).max(60),
  kind: z.enum(["person", "product", "org", "number", "term"]),
  /** a person's title, written exactly: 「产品负责人」 */
  title: z.string().max(40).optional(),
  /** ways it must not be written (seen before, or easy to get wrong) */
  wrong: z.array(z.string().min(1).max(60)).max(20).default([]),
  note: z.string().max(80).optional(),
});
export type FactName = z.infer<typeof FactName>;

export const FactShot = z.object({
  id: Id,
  file: z.string().min(1),
  /** which page or screen this is */
  what: z.string().min(1).max(60),
});
export type FactShot = z.infer<typeof FactShot>;

export const BrandFacts = z.object({
  v: z.literal(1).default(1),
  /** the brand's own name */
  brand: z.string().max(40).optional(),
  logos: z.array(FactLogo).max(20).default([]),
  colors: z.array(FactColor).max(24).default([]),
  fonts: z.array(FactFont).max(8).default([]),
  names: z.array(FactName).max(300).default([]),
  screenshots: z.array(FactShot).max(60).default([]),
  updatedAt: z.string().optional(),
});
export type BrandFacts = z.infer<typeof BrandFacts>;

/** A project's own facts: items with a global item's id replace it, `off` hides global items here, the rest are added. */
export const ProjectFacts = BrandFacts.extend({
  off: z.array(Id).max(400).default([]),
  /** the reference video's rule card this project follows (core/brand/rulecard.ts) */
  ruleCard: z.string().max(40).optional(),
});
export type ProjectFacts = z.infer<typeof ProjectFacts>;

export type From = "global" | "project";
type Listed = "logos" | "colors" | "fonts" | "names" | "screenshots";
type Tagged<T> = T & { from: From };

/** The facts that hold for one project, each saying where it comes from. */
export interface EffectiveFacts {
  brand?: string;
  logos: Array<Tagged<FactLogo>>;
  colors: Array<Tagged<FactColor>>;
  fonts: Array<Tagged<FactFont>>;
  names: Array<Tagged<FactName>>;
  screenshots: Array<Tagged<FactShot>>;
  ruleCard?: string;
}

export const LISTS: readonly Listed[] = ["logos", "colors", "fonts", "names", "screenshots"];

function mergeList<T extends { id: string }>(global: readonly T[], own: readonly T[], off: ReadonlySet<string>): Array<Tagged<T>> {
  const mine = new Map(own.map((x) => [x.id, x]));
  const kept = global.filter((x) => !off.has(x.id)).map((x) => (mine.has(x.id) ? { ...mine.get(x.id)!, from: "project" as const } : { ...x, from: "global" as const }));
  const added = own.filter((x) => !global.some((g) => g.id === x.id)).map((x) => ({ ...x, from: "project" as const }));
  return [...kept, ...added];
}

export function mergeFacts(global: BrandFacts, project?: ProjectFacts | null): EffectiveFacts {
  const own = project ?? ProjectFacts.parse({});
  const off = new Set(own.off);
  return {
    brand: own.brand ?? global.brand,
    logos: mergeList(global.logos, own.logos, off),
    colors: mergeList(global.colors, own.colors, off),
    fonts: mergeList(global.fonts, own.fonts, off),
    names: mergeList(global.names, own.names, off),
    screenshots: mergeList(global.screenshots, own.screenshots, off),
    ...(own.ruleCard ? { ruleCard: own.ruleCard } : {}),
  };
}

/** What a video is going to show, as the AI plans it; facts it needs are looked up against this. */
export const FactNeed = z.object({
  /** a logo is shown on this kind of background */
  logo: z.enum(["dark", "light", "any"]).optional(),
  /** brand colours are used */
  colors: z.boolean().optional(),
  /** brand fonts are used */
  fonts: z.boolean().optional(),
  /** people the video names or shows, as the script refers to them: 「产品负责人」「嘉宾李老师」 */
  people: z.array(z.string().min(1).max(40)).max(30).optional(),
  /** products, companies, terms whose spelling matters */
  products: z.array(z.string().min(1).max(40)).max(30).optional(),
  /** product screens the video shows: 「剪辑台主界面」 */
  screenshots: z.array(z.string().min(1).max(40)).max(30).optional(),
});
export type FactNeed = z.infer<typeof FactNeed>;

export interface MissingFact {
  kind: "logo" | "color" | "font" | "person" | "product" | "screenshot";
  /** what to ask the person for, in their words */
  what: string;
  /** why the video needs it */
  why: string;
}

/** Loose comparison for names of things: no spaces or punctuation, latin letters in lower case. */
export const looseText = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[\s\-_·•・.,，。:：'"“”‘’()（）]/g, "");

const overlaps = (a: string, b: string) => {
  const x = looseText(a);
  const y = looseText(b);
  return x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x));
};

const LOGO_ON: Record<"dark" | "light" | "any", string> = { dark: "深色底用的 logo", light: "浅色底用的 logo", any: "logo" };

/**
 * Facts the video needs that are not there. Without a plan it checks the basics a branded video always uses:
 * a logo, the main colour, a title font.
 */
export function missingFacts(f: EffectiveFacts, need: FactNeed = { logo: "any", colors: true, fonts: true }): MissingFact[] {
  const out: MissingFact[] = [];
  if (need.logo) {
    const fits = f.logos.some((l) => need.logo === "any" || l.on === need.logo || l.on === "any");
    if (!fits) out.push({ kind: "logo", what: LOGO_ON[need.logo], why: need.logo === "any" ? "视频里要出现 logo" : `logo 要放在${need.logo === "light" ? "浅色" : "深色"}画面上` });
  }
  if (need.colors && !f.colors.some((c) => c.role === "main")) out.push({ kind: "color", what: "品牌主色（色值）", why: "标题和强调要用品牌色" });
  if (need.fonts && !f.fonts.some((x) => x.role === "title")) out.push({ kind: "font", what: "标题字体", why: "标题要用品牌字体" });
  for (const who of need.people ?? []) {
    const known = f.names.some((n) => n.kind === "person" && (overlaps(n.text, who) || (n.title !== undefined && overlaps(n.title, who))));
    if (!known) out.push({ kind: "person", what: `「${who}」的名字和职位怎么写`, why: "视频里会说到或写出这个人" });
  }
  for (const what of need.products ?? []) {
    const known = f.names.some((n) => n.kind !== "person" && overlaps(n.text, what));
    if (!known) out.push({ kind: "product", what: `「${what}」的准确写法`, why: "名字要一字不差" });
  }
  for (const page of need.screenshots ?? []) {
    if (!f.screenshots.some((s) => overlaps(s.what, page))) out.push({ kind: "screenshot", what: `「${page}」的截图`, why: "讲产品只用真实截图，不生成假界面" });
  }
  return out;
}

export interface Misspelling {
  /** what is written */
  found: string;
  /** how it must be written */
  right: string;
  /** where in the text */
  index: number;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** short names would match inside other words */
const NEAR_MIN = 3;

/**
 * Names written wrong in a piece of text: a listed wrong spelling, or the right name with other spacing or letter
 * case (「AI 画图板」 for 「AI画图板」, 「Iphone」 for 「iPhone」).
 */
export function misspellings(text: string, names: readonly FactName[]): Misspelling[] {
  const hits: Misspelling[] = [];
  // places written right: a "wrong" spelling that is only part of a right one (a longer name) is no mistake
  const right: Array<[number, number]> = [];
  for (const n of names) {
    for (let i = text.indexOf(n.text); i >= 0; i = text.indexOf(n.text, i + 1)) right.push([i, i + n.text.length]);
  }
  const reported: Array<[number, number]> = [];
  const report = (found: string, n: FactName, i: number) => {
    const end = i + found.length;
    if (right.some(([a, b]) => a <= i && end <= b)) return;
    if (reported.some(([a, b]) => i < b && end > a)) return;
    hits.push({ found, right: n.text, index: i });
    reported.push([i, end]);
  };
  for (const n of names) {
    for (const w of n.wrong) for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) report(w, n, i);
    const chars = [...n.text.replace(/\s+/g, "")];
    if (chars.length < NEAR_MIN) continue;
    const near = new RegExp(chars.map(escape).join("[\\s\\-_·・]*"), "giu");
    for (const m of text.matchAll(near)) if (m[0] !== n.text) report(m[0], n, m.index);
  }
  return hits.sort((a, b) => a.index - b.index);
}

/** The colours, words and files a storyboard shot carries (src/core/storyboard/contract.ts FactsRef, minus asset ids). */
export function factsWords(f: EffectiveFacts): { colors: string[]; words: string[] } {
  const order = ["main", "accent", "caption", "text", "background", "other"];
  const colors = [...f.colors].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)).map((c) => c.hex);
  const words = f.names.map((n) => (n.title ? `${n.text}（${n.title}）` : n.text));
  return { colors, words: f.brand && !words.includes(f.brand) ? [f.brand, ...words] : words };
}

const ROLE: Record<FactColor["role"], string> = { main: "主色", accent: "强调色", background: "底色", caption: "字幕色", text: "文字色", other: "其他" };

/** The facts as a few lines for the AI. */
export function factsText(f: EffectiveFacts): string {
  const lines: string[] = ["品牌事实（只照用，不编；缺的先问用户，不画替身）："];
  if (f.brand) lines.push(`品牌名：${f.brand}`);
  lines.push(f.colors.length ? `颜色：${f.colors.map((c) => `${c.name || ROLE[c.role]} ${c.hex}${c.use ? `（${c.use}）` : ""}`).join("；")}` : "颜色：未提供");
  lines.push(f.fonts.length ? `字体：${f.fonts.map((x) => `${x.role === "title" ? "标题" : x.role === "body" ? "正文" : "其他"} ${x.family}${x.weight ? ` ${x.weight}` : ""}`).join("；")}` : "字体：未提供");
  lines.push(f.logos.length ? `logo：${f.logos.map((l) => `${LOGO_ON[l.on]}${l.note ? `（${l.note}）` : ""}`).join("；")}（用原文件，不重画、不改色）` : "logo：未提供");
  if (f.names.length) lines.push(`名字写法：${f.names.map((n) => `${n.text}${n.title ? ` · ${n.title}` : ""}${n.wrong.length ? `（不能写成 ${n.wrong.join("、")}）` : ""}`).join("；")}`);
  lines.push(f.screenshots.length ? `产品截图：${f.screenshots.map((s) => s.what).join("、")}（只用这些，不生成假界面）` : "产品截图：未提供");
  return lines.join("\n");
}
