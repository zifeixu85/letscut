import { z } from "zod";
import { US, type Project } from "../../core/model.ts";
import { ANCHORS, BAR_PALETTES, BAR_STYLES, barStyle } from "../../core/progressbar/catalog.ts";
import { barFit, barRect } from "../../core/progressbar/layout.ts";
import { MAX_SEGMENTS, type BarAnchor, type ProgressBar } from "../../core/progressbar/model.ts";
import { addBarOps, removeBarOps, setBarEndOps, setBarSpecOps, snapToSentence, type SegmentInput } from "../../core/progressbar/ops.ts";
import { barLayout, barSpec, barTrack, contentEnd } from "../../core/progressbar/timeline.ts";
import { applyOps, type OpInput } from "../../core/ops.ts";
import { isTall } from "../../core/safe-area.ts";
import { projectFormats, projectForFormat } from "../../core/visuals/formats.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { retitleOps } from "../../core/progressbar/localize.ts";
import { registerTool } from "../tools.ts";
import { coverBurnedBar } from "./cover.ts";

/** AI tools for the progress bar. Seconds outside, µs inside; the AI says what it wants, the software lays the layers out. */

const sec = (us: number) => Math.round(us / 1000) / 1000;
const ProjectId = z.string().describe("项目 id，如 prj_xxx");

const POSITIONS = {
  auto: "auto",
  top: "top",
  above_captions: "caption",
  above_captions_wide: "wide",
  bottom: "bottom",
} as const satisfies Record<string, BarAnchor>;

const STYLES = BAR_STYLES.map((s) => `${s.id} (${s.name}: ${s.hint})`).join("; ");
const PALETTES = BAR_PALETTES.map((p) => `${p.id} (${p.name})`).join(", ");

const WHEN = "Add a progress bar only when the user asks for one (进度条 / 分段进度). If they did not say which look they want, offer 2–3 with offer_choices first. "
  + "Read the transcript and split at real topic changes: 2–6 segments, each title a few characters (the band has little room). "
  + "Leave `position` out: the software places the bar by the platform rule. Name one only when the user asks where it goes; above_captions_wide runs under the platform's buttons on a tall video, so only when they ask for it. "
  + "Never build a progress bar with create_motion_graphic.";

interface Summary { style: string; palette: string; position: string; hidden: boolean; start: number; end: number; segments: Array<{ start: number; title: string }> }

function summary(p: Project): Summary | null {
  const t = barLayout(p);
  if (!t) return null;
  const spec = barSpec(p);
  return {
    style: barStyle(spec.style).id, palette: spec.fill ?? spec.palette, position: ANCHORS.find((a) => a.id === spec.anchor)?.name ?? spec.anchor, hidden: Boolean(barTrack(p)?.hidden),
    start: sec(t.start), end: sec(t.end), segments: t.segments.map((s) => ({ start: sec(s.start), title: s.title })),
  };
}

/** Titles that do not fit in any of the project's sizes: said so the AI can shorten them, before anything changes. */
function refuseLongTitles(p: Project): void {
  const issues = projectFormats(p.settings).flatMap((id) => barFit(projectForFormat(p, id)).map((i) => ({ ...i, size: id })));
  if (!issues.length) return;
  const worst = new Map<number, (typeof issues)[number]>();
  for (const i of issues) if (!worst.has(i.index) || i.room < worst.get(i.index)!.room) worst.set(i.index, i);
  throw new Error(`这些标题放不下，改短后再设：${[...worst.values()].map((i) => `第 ${i.index + 1} 段「${i.title}」最多 ${i.room} 个汉字或 ${i.latin} 个字母（${i.size}）`).join("；")}`);
}

function colorPatch(color: string | undefined): Partial<ProgressBar> {
  if (!color) return {};
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return { fill: color.toUpperCase() };
  if (BAR_PALETTES.some((p) => p.id === color)) return { palette: color, fill: undefined };
  throw new Error(`没有这个配色：${color}（可用：${BAR_PALETTES.map((p) => p.id).join("、")}，或 #RRGGBB）`);
}

function positionPatch(p: Project, position: keyof typeof POSITIONS | undefined): { patch: Partial<ProgressBar>; note?: string } {
  if (!position) return { patch: {} };
  // any named position replaces what was dragged
  const clear = { places: undefined };
  if (position === "bottom" && isTall(p.settings)) return { patch: { anchor: "top", ...clear }, note: "竖屏的底边会被平台文案盖住，放到顶部了" };
  // on a wide frame the two are the same; set as 通栏 it would reach under the buttons of a tall version
  if (position === "above_captions_wide" && !isTall(p.settings)) return { patch: { anchor: "caption", ...clear } };
  return { patch: { anchor: POSITIONS[position], ...clear } };
}

registerTool({
  name: "get_progress_bar",
  title: "看进度条",
  description: `The project's progress bar now (style, colours, position, segments), or null, and the looks to choose from. ${WHEN} Styles: ${STYLES}. Palettes: ${PALETTES}.`,
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    return {
      bar: summary(p),
      videoEnd: sec(contentEnd(p)),
      styles: BAR_STYLES.map(({ id, name, hint }) => ({ id, name, hint })),
      palettes: BAR_PALETTES.map(({ id, name, fill }) => ({ id, name, fill })),
      positions: Object.keys(POSITIONS),
    };
  },
});

registerTool({
  name: "set_progress_bar",
  title: "设置进度条",
  description: `Put a progress bar on the video, or change it. One call: give \`segments\` to set or replace the segments (each a start second and an optional title; the first start is where the bar begins), and any of style, color, position, end to change only those. The bar then follows the timeline by itself: cuts move the segments, no need to set it again. ${WHEN} Styles: ${STYLES}. Colors: ${PALETTES}, or #RRGGBB for the progress. A title that does not fit comes back as an error with how many characters fit: shorten it and call again.`,
  input: z.object({
    projectId: ProjectId,
    segments: z.array(z.object({ start: z.number().nonnegative(), title: z.string().max(40).optional() })).min(1).max(MAX_SEGMENTS).optional(),
    style: z.enum(BAR_STYLES.map((s) => s.id) as [string, ...string[]]).optional(),
    color: z.string().optional().describe(`配色 id（${BAR_PALETTES.map((p) => p.id).join("、")}）或 #RRGGBB`),
    position: z.enum(Object.keys(POSITIONS) as [keyof typeof POSITIONS, ...Array<keyof typeof POSITIONS>]).optional(),
    end: z.number().positive().optional().describe("进度条结束的秒数，比片尾早时用；不写就走到片尾"),
    titles: z.array(z.string().max(40)).min(1).max(MAX_SEGMENTS).optional().describe("只换段名（比如换成译文），按顺序，个数和现有的段一样；时间不变"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const had = barLayout(p);
    if (!had && !i.segments) throw new Error("这个项目还没有进度条：第一次要给 segments");
    if (i.segments && i.titles) throw new Error("segments 和 titles 只给一个：segments 连时间一起设，titles 只换段名");
    const position = positionPatch(p, i.position);
    const look: Partial<ProgressBar> = { ...(i.style ? { style: i.style } : {}), ...colorPatch(i.color), ...position.patch };
    let ops: OpInput[];
    if (i.segments) {
      const sentences = timelineSentences(p);
      const segments: SegmentInput[] = i.segments.map((s, n) => ({ start: n === 0 ? Math.round(s.start * US) : snapToSentence(Math.round(s.start * US), sentences), title: s.title ?? "" }));
      ops = addBarOps(p, look, segments, i.end !== undefined ? Math.round(i.end * US) : had && had.end < contentEnd(p) ? had.end : undefined);
    } else {
      const end = i.end !== undefined ? setBarEndOps(p, Math.round(i.end * US)) : [];
      if (i.end !== undefined && !end.length) throw new Error(`结束时间要晚于进度条的开始（${sec(had!.start)} 秒）`);
      ops = [...setBarSpecOps(p, look), ...end, ...(i.titles ? retitleOps(p, i.titles) : [])];
    }
    refuseLongTitles(applyOps(p, ops));
    const r = await ctx.services.store.edit(i.projectId, ops, { author: ctx.author, label: had ? "修改进度条" : "加入进度条", turnId: ctx.turnId });
    const box = barRect(r.project);
    return { ok: true, version: r.project.version, bar: summary(r.project), place: { top: Math.round(box.y), height: box.h, width: box.w }, ...(position.note ? { note: position.note } : {}) };
  },
});

registerTool({
  name: "cover_burned_progress_bar",
  title: "盖住原进度条",
  description: "When the footage already has a progress bar burned into it (chapter titles on a bar across the picture) and the user wants it replaced: finds it in the main footage, reads its place, segments, colours and titles (the local AI reads the titles), and puts our own bar exactly over it, so it can be retitled (translated) or restyled. Takes some seconds. Afterwards use set_progress_bar with `titles` to change the words. Only when asked.",
  input: z.object({ projectId: ProjectId }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await coverBurnedBar(ctx.services, i.projectId, { author: ctx.author, turnId: ctx.turnId });
    return r.found ? { ok: true, ...r } : { ok: false, note: r.note };
  },
});

registerTool({
  name: "remove_progress_bar",
  title: "移除进度条",
  description: "Take the progress bar off the video. The user can undo it.",
  input: z.object({ projectId: ProjectId }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    if (!barLayout(p)) return { ok: true, note: "这个项目没有进度条" };
    const r = await ctx.services.store.edit(i.projectId, removeBarOps(), { author: ctx.author, label: "移除进度条", turnId: ctx.turnId });
    return { ok: true, version: r.project.version };
  },
});
