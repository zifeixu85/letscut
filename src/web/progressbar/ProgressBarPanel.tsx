import { useEffect, useRef, useState } from "react";
import { barStyle } from "../../core/progressbar/catalog.ts";
import type { ProgressBar } from "../../core/progressbar/model.ts";
import type { Project } from "../../core/model.ts";
import { addBarOps, barSpan, chapterSegments, evenSegments, removeBarOps, setBarEndOps, setBarSpecOps, splitSegmentOps, type SegmentInput } from "../../core/progressbar/ops.ts";
import { barLayout, barSpec, barTrack, contentEnd } from "../../core/progressbar/timeline.ts";
import { timelineSentences } from "../../core/visuals/transcript.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { useEditor } from "../lib/store.ts";
import { coverBurned, outline } from "./api.ts";
import { PalettePick, SegmentList, StylePick } from "./pickers.tsx";

const EVEN_COUNTS = [2, 3, 4, 5];

/**
 * The 进度条 page under ⋯ › 包装. The bar works from the first click (one segment over the whole video); the ways to
 * split it are behind the ⋯. Position lives on the bar itself, in the picture, where it can be seen.
 */
export function ProgressBarPanel() {
  const project = useEditor((s) => s.project);
  // the page stays mounted behind the ⋯ while another project is loading
  return project ? <Panel project={project} /> : null;
}

function Panel({ project }: { project: Project }) {
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const [draft, setDraft] = useState<ProgressBar>(() => barSpec(project));
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [reading, setReading] = useState(false);
  const leaving = useRef<AbortController | null>(null);
  useEffect(() => () => leaving.current?.abort(), []);
  const bar = barLayout(project);
  const spec = bar ? barSpec(project) : draft;

  const look = (patch: Partial<ProgressBar>, label: string) => {
    if (bar) void edit(setBarSpecOps(project, patch), label);
    else setDraft({ ...draft, ...patch });
  };
  const place = (segments: SegmentInput[], label: string) => {
    const [first, ...rest] = segments;
    if (!first) return;
    const span = barSpan(project);
    try {
      // the first title may come a moment in (the first word, a chapter card): the bar still starts where it starts
      void edit(addBarOps(project, spec, [{ ...first, start: span.start }, ...rest], bar ? span.end : undefined), label);
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); }
  };
  const split = () => {
    const at = useEditor.getState().playhead;
    const ops = splitSegmentOps(project, at);
    if (ops.length) void edit(ops, "进度条分段");
    else toast({ tone: "info", text: "播放头太靠近已有的分界，或者已经到分段上限了" });
  };
  const fromScript = async () => {
    const ask = new AbortController();
    leaving.current = ask;
    setReading(true);
    try {
      const segments = await outline(project.id, ask.signal);
      // the answer fits the timeline it was asked about, and reading takes a while
      const now = useEditor.getState().project;
      if (now?.id !== project.id) return;
      if (now.version !== project.version) toast({ tone: "info", text: "分段期间时间线改过了，这次的结果没有用，再点一次就好" });
      else place(segments, "按文稿自动分段");
    } catch (e) {
      if (!ask.signal.aborted) toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally { setReading(false); }
  };
  const cover = async () => {
    const ask = new AbortController();
    leaving.current = ask;
    setReading(true);
    try {
      const r = await coverBurned(project.id, ask.signal);
      if (!r.found) toast({ tone: "info", text: r.note ?? "画面里没有找到进度条" });
      else toast({ tone: r.note ? "info" : "ok", text: r.note ?? `盖住了原进度条：${r.segments?.length ?? 0} 段，段名可以直接改` });
    } catch (e) {
      if (!ask.signal.aborted) toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally { setReading(false); }
  };
  const endAt = (at: number, label: string) => {
    const ops = setBarEndOps(project, at);
    if (ops.length) void edit(ops, label);
    else toast({ tone: "info", text: "播放头在进度条开始之前" });
  };
  const chapters = chapterSegments(project);
  const playhead = () => useEditor.getState().playhead;
  const entries: MenuEntry[] = [
    { label: reading ? "AI 正在读文稿…" : "按文稿自动分段", hint: "AI 读文稿，分在话题转换处", disabled: reading, onSelect: () => void fromScript() },
    ...EVEN_COUNTS.map((n) => ({ label: `平均分成 ${n} 段`, hint: n === EVEN_COUNTS[0] ? "边界贴到句子开头" : undefined, onSelect: () => place(evenSegments(barSpan(project), n, timelineSentences(project)), `平均分成 ${n} 段`) })),
    ...(chapters.length ? [{ label: "用章节卡的时间", hint: `${chapters.length} 张章节卡`, onSelect: () => place(chapters, "用章节卡分段") }] : []),
    { label: reading ? "正在读画面…" : "盖住画面里原有的进度条", hint: "照原条的位置、分段和颜色放一条新的，段名能改", disabled: reading, onSelect: () => void cover() },
    ...(bar ? ["divider" as const,
      { label: "进度条在播放头结束", hint: "片尾不想要进度条时用", onSelect: () => endAt(playhead(), "进度条提前结束") },
      { label: "进度条走到片尾", disabled: bar.end >= contentEnd(project), onSelect: () => endAt(contentEnd(project), "进度条走到片尾") },
    ] : []),
  ];

  return (
    <div className="vz-insert-body pb-panel">
      <section>
        <h4>样式</h4>
        <StylePick spec={spec} onPick={(style) => look({ style }, `进度条样式：${barStyle(style).name}`)} />
      </section>
      <section>
        <h4>配色</h4>
        <PalettePick spec={spec} onPick={(palette) => look({ palette, fill: undefined }, "进度条配色")} onFill={(fill) => look({ fill }, "进度条颜色")} />
      </section>
      {bar && <section><h4>分段 <small>标题可以留空</small></h4><SegmentList project={project} /></section>}
      <div className="pb-actions">
        {bar
          ? <button type="button" className="btn sm" title="在播放头的位置切出新的一段" onClick={split}>在播放头分段</button>
          : <button type="button" className="btn primary" disabled={contentEnd(project) <= 0} title="先铺满整条视频，再分段" onClick={() => place([{ start: 0, title: "" }], "加入进度条")}>加入进度条</button>}
        <button type="button" className="icon-btn ghost" aria-label="更多分段方式" aria-expanded={Boolean(menu)} title="更多：按文稿分段、平均分段" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); }}><I.more size={15} /></button>
        {bar && <button type="button" className="btn sm ghost pb-remove" title="从视频上去掉进度条，能撤销" onClick={() => void edit(removeBarOps(), "移除进度条")}>移除</button>}
      </div>
      {bar && barTrack(project)?.hidden ? <p className="vz-hint">进度条的轨道隐藏了，预览和导出都不显示，在时间线上打开就回来。</p> : bar ? <p className="vz-hint">点画面里的进度条可以拖动，换位置和样式也在那里。</p> : <p className="vz-hint">默认按平台规范放好，加入后可以在画面上拖到任何位置。</p>}
      {menu && <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={entries} />}
    </div>
  );
}
