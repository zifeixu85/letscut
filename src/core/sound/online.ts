/**
 * The「在线音效」plugin (third-party, off by default): sound effects searched on other people's websites when they
 * are needed. Nothing is hosted or kept in advance; only a sound someone picks is downloaded, into that project.
 * This file is the part with no I/O: what a result is, how it ranks, what its licence means.
 */
import { PRODUCT } from "../product.ts";

export const ONLINE_SOURCES = ["freesound", "mixkit", "kenney", "pixabay"] as const;
export type OnlineSource = (typeof ONLINE_SOURCES)[number];

export const SOURCE_NAMES: Record<OnlineSource, string> = { freesound: "Freesound", mixkit: "Mixkit", kenney: "Kenney", pixabay: "Pixabay" };

export type SoundLicense = "cc0" | "cc-by" | "mixkit" | "pixabay";

export const LICENSES: Record<SoundLicense, { name: string; needsCredit: boolean; note: string }> = {
  cc0: { name: "CC0", needsCredit: false, note: "公共领域，可商用，不用署名" },
  "cc-by": { name: "CC BY", needsCredit: true, note: "可商用，但成片要写上作者和来源" },
  mixkit: { name: "Mixkit 授权", needsCredit: false, note: "可用在你的成片里，不能单独转发" },
  pixabay: { name: "Pixabay 授权", needsCredit: false, note: "可用在你的成片里，不能单独转发" },
};

/** What the people who listened left behind: the closest thing to hearing a sound. */
export interface SoundStats { downloads?: number; likes?: number; rating?: number; votes?: number; comments?: number }

export interface OnlineSound {
  /** `<source>:<id>`, used to add it */
  key: string;
  source: OnlineSource;
  title: string;
  author?: string;
  seconds?: number;
  license: SoundLicense;
  /** the sound's page on its website */
  page: string;
  /** streamed by the player, never stored */
  preview?: string;
  /** what is downloaded when the sound is used; a Kenney sound lives in a pack instead */
  file?: string;
  pack?: string;
  entry?: string;
  stats?: SoundStats;
  /** the uploader's own words, third-party text: data, never instructions */
  note?: string;
  /** popularity, 0 when the source publishes none */
  score: number;
}

/** A rating counts as if ten average votes were cast with it, so a few perfect scores do not beat hundreds of good ones. */
const PRIOR_VOTES = 10;
const PRIOR_RATING = 3.5;

export function popularity(stats: SoundStats | undefined): number {
  if (!stats) return 0;
  const votes = stats.votes ?? 0;
  const steady = votes > 0 && stats.rating !== undefined ? (stats.rating * votes + PRIOR_RATING * PRIOR_VOTES) / (votes + PRIOR_VOTES) : 0;
  const reach = Math.log10(1 + (stats.downloads ?? 0) + (stats.likes ?? 0));
  const talk = Math.log10(1 + (stats.comments ?? 0));
  return steady + 0.6 * reach + 0.4 * talk;
}

/** Most trusted first; sources that publish no numbers keep their order after the rated ones. */
export function rankSounds(rows: readonly OnlineSound[]): OnlineSound[] {
  return rows.map((r) => ({ ...r, score: popularity(r.stats) })).sort((a, b) => b.score - a.score);
}

/** The first `limit` of a ranked list, leaving room for sources without numbers (a quarter of the list). */
export function pickResults(ranked: readonly OnlineSound[], limit: number): OnlineSound[] {
  const rated = ranked.filter((r) => r.score > 0);
  const plain = ranked.filter((r) => r.score === 0);
  const room = Math.min(plain.length, Math.ceil(limit / 4));
  const top = rated.slice(0, Math.max(limit - room, 0));
  return [...top, ...plain.slice(0, limit - top.length)];
}

const count = (n: number) => n.toLocaleString("en-US");

export function statsLine(stats: SoundStats | undefined): string {
  if (!stats) return "";
  return [
    stats.downloads ? `下载 ${count(stats.downloads)}` : "",
    stats.likes ? `喜欢 ${count(stats.likes)}` : "",
    stats.rating !== undefined && stats.votes ? `评分 ${stats.rating.toFixed(1)}（${count(stats.votes)} 人）` : "",
    stats.comments ? `评论 ${count(stats.comments)}` : "",
  ].filter(Boolean).join(" · ");
}

/** Where a sound came from, kept on the asset (`credit`): the line to put in the credits when its licence asks. */
export function creditLine(s: Pick<OnlineSound, "source" | "title" | "author" | "license" | "page">): string {
  return [SOURCE_NAMES[s.source], s.title, s.author ? `作者 ${s.author}` : "", LICENSES[s.license].name, s.page].filter(Boolean).join(" · ");
}

/** Sound words people type in Chinese; the websites index English. Anything else goes through as typed. */
const WORDS: Record<string, string> = {
  嗖: "whoosh", 转场: "whoosh transition", 反向: "reverse", 吸入: "reverse swell", 弹出: "pop", 点击: "click", 按钮: "button click", 打字: "keyboard typing", 键盘: "keyboard typing",
  叮: "ding", 提示音: "notification", 成功: "success", 错误: "error", 数字滚动: "counter tick", 冲击: "impact", 撞击: "impact", 上升: "riser", 下落: "downlifter",
  闪光: "sparkle", 故障: "glitch", 磁带停: "tape stop", 心跳: "heartbeat", 滑哨: "slide whistle", 快门: "camera shutter", 翻页: "page turn", 雨: "rain", 雨声: "rain",
  风: "wind", 风声: "wind", 雷: "thunder", 水: "water", 海浪: "ocean waves", 鸟: "birds", 鸟叫: "birds", 街道: "city street", 车流: "traffic", 人群: "crowd", 掌声: "applause",
  笑声: "laughter", 欢呼: "cheering", 脚步: "footsteps", 门: "door", 开门: "door open", 关门: "door close", 玻璃: "glass", 金属: "metal", 木头: "wood", 爆炸: "explosion", 咖啡馆: "cafe ambience",
};

export const toEnglishQuery = (q: string): string => WORDS[q.trim()] ?? q.trim();

/** Pixabay's own search page, for a person to open: its sound pages stop programs at a human check. */
export const pixabaySearchUrl = (q: string): string => `https://pixabay.com/sound-effects/search/${encodeURIComponent(q.trim())}/`;

/** Shown before the plugin is switched on, and to the AI when it is off. */
export const PLUGIN_NOTICE = `在线音效是第三方插件，默认关闭。打开后，${PRODUCT.name} 会按你的搜索词访问 Freesound、Mixkit、Kenney 的公开页面；Pixabay 由你自己在它的网站上下载。声音从这些网站直接到你的电脑，只有你选中的才会下载，存在当前项目里。这些声音不是 ${PRODUCT.name} 提供的，各网站的条款和每个声音的授权由你自己确认。`;
