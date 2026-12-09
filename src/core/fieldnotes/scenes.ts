import { FIELDNOTES_ENGINE } from "../edition/index.ts";
import { TERM_ICON, icon, pickIcon } from "./icons.ts";
import type {
  BarsParams, BulletsParams, CasefileParams, ChapterParams, ChatParams, ChecklistParams, CompareParams, EndParams, FlowParams, HubParams,
  LayersParams, LoopParams, NumberParams, OpenerParams, QuoteParams, StampParams, StatementParams, TermParams, TimelineParams, TocParams,
} from "./params.ts";

/**
 * The 「现场手记」 layouts, ported from the 16:9 engine (player/scenes.js). Each returns the HTML of one shot on a
 * 1920×1080 stage. Elements enter with classes (.e/.l/.r/.p/.w/.f/.z/.dr/.st/.flip) and a --d delay; the page
 * runtime (page.ts) seeks every CSS animation, counts [data-count] numbers and moves [data-orbit] dots.
 * What used to come from the engine's global data (chapters, total length, shot index) is a parameter here.
 */

export interface SceneCtx {
  /** seconds the shot lasts */
  dur: number;
  /** continues the previous shot: elements are already in place */
  hold: boolean;
}

const esc = (s: unknown = "") => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const rich = (s = "", md = 1) => esc(s).replace(/\[\[(.+?)\]\]/g, (_m, x: string) => `<mark style="--md:${md}s">${x}</mark>`);
export const plain = (s = "") => String(s).replace(/\[\[|\]\]/g, "");
/** visual length: CJK counts 1, Latin ≈ 0.56 */
export const vlen = (s = "") => [...plain(s)].reduce((n, c) => n + (/[⺀-鿿＀-￯　-〿]/.test(c) ? 1 : 0.56), 0);
const fit = (lines: string[], max: number, min: number, width: number) => Math.max(min, Math.min(max, Math.floor((width * 0.92) / Math.max(1, ...lines.map(vlen)))));
const d = (s: number, extra = "") => `style="--d:${s.toFixed(2)}s;${extra}"`;
const stag = (n: number, dur: number, start = 0.4, max = 1.5) => {
  const per = n > 1 ? Math.max(0.25, Math.min(max, (dur * 0.7 - start) / n)) : 0;
  return Array.from({ length: n }, (_, i) => start + i * per);
};
const two = (n: number) => String(n + 1).padStart(2, "0");
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** "要点：说明" → ["要点", "说明"] (like the engine, text after a second colon is not shown) */
const splitKey = (s: string): [string, string | undefined] => {
  const parts = s.split(/[：:]/);
  return [parts[0] ?? "", parts[1]];
};
const colorVar = (c?: string) => (c === "ok" ? "var(--ok)" : c === "sig" ? "var(--sig)" : "var(--warn)");

// ---------- 开场：标题 + 收藏提示 ----------
function opener(v: OpenerParams, x: SceneCtx): string {
  const pos = [[1010, 30, -6], [1330, 60, 5], [1100, 210, -3], [1420, 250, 7], [990, 380, 4], [1250, 420, -5], [1500, 150, -8], [1560, 400, 3]] as const;
  return `<div class="inner dark">
<div style="position:absolute;left:0;top:70px;width:920px">
  ${v.tag ? `<div class="tag l" ${d(0.1)}>${esc(v.tag)}</div>` : ""}
  <div class="h e" ${d(0.25)} style="font-size:136px">${v.title.map(esc).join("<br>")}</div>
  <div class="w" ${d(0.8)} style="width:300px;height:14px;background:var(--sig);margin:34px 0 34px"></div>
  ${v.sub ? `<div class="sub e" ${d(0.9)} style="font-size:42px">${esc(v.sub)}</div>` : ""}
  ${v.pills.length ? `<div class="f" ${d(1.4)} style="display:flex;gap:16px;margin-top:40px">
    ${v.pills.map((b) => `<span class="pill" style="color:#F4F1EA;border-color:rgba(244,241,234,.4)">${esc(b)}</span>`).join("")}
  </div>` : ""}
</div>
${v.words.map((w, i) => { const p = pos[i]!; return `<div class="f" ${d(0.6 + i * 0.12, `position:absolute;left:${p[0]}px;top:${p[1]}px`)}><div style="--rot:${p[2]}deg;animation:float ${5 + (i % 3)}s ease-in-out ${-i}s infinite;padding:16px 26px;border-radius:14px;background:${i % 3 === 0 ? "var(--sig)" : "var(--night2)"};border:2px solid ${i % 3 === 0 ? "var(--sig)" : "rgba(255,255,255,.16)"};font:600 30px var(--mono);color:#F4F1EA;white-space:nowrap;box-shadow:0 20px 40px rgba(0,0,0,.35)">${esc(w)}</div></div>`; }).join("")}
${v.cta ? `<div class="p" ${d(Math.min(3.2, x.dur * 0.45), "position:absolute;right:30px;bottom:40px")}>
  <div style="display:flex;align-items:center;gap:22px;padding:24px 34px;border-radius:22px;background:#F4F1EA;color:var(--ink);box-shadow:0 24px 60px rgba(0,0,0,.45)">
    <div style="width:84px;height:84px;border-radius:50%;background:var(--sig);display:flex;align-items:center;justify-content:center;color:#fff;animation:pulse 1.4s ease-in-out infinite">${icon("star", { cls: "starI" }).replace("<svg", '<svg style="width:46px;height:46px"')}</div>
    <div><div style="font-weight:800;font-size:44px">${esc(v.cta)}</div>${v.ctaSub ? `<div style="font:500 24px var(--mono);color:var(--mute);margin-top:6px">${esc(v.ctaSub)}</div>` : ""}</div>
  </div>
</div>` : ""}
</div>`;
}

// ---------- 目录：各部分按旁白依次点亮 ----------
function toc(v: TocParams, x: SceneCtx): string {
  const ch = v.chapters;
  const focus = new Set(v.focus);
  const marked = (i: number) => v.guideTags.some((g) => g.chapters.includes(i));
  return `<div class="inner dark">
<div class="${x.hold ? "" : "e"}" ${d(0.05)} style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:34px">
  <div class="ttl" style="font-size:58px">${esc(v.title)}</div>
  <div style="font:600 26px var(--mono);color:rgba(244,241,234,.6)">共 ${mmss(v.total)} · ${ch.length} 个部分</div>
</div>
<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:26px">
${ch.map((c, i) => {
    const on = focus.has(i);
    const tags = v.guide ? v.guideTags.filter((g) => g.chapters.includes(i)).map((g) => `<span style="padding:6px 14px;border-radius:999px;${g.hot ? "background:var(--sig);color:#fff" : "background:#F4F1EA;color:var(--ink)"}">${esc(g.label)}</span>`).join("") : "";
    const dimmed = (focus.size > 0 && !on) || (v.guide && !marked(i));
    return `<div class="${x.hold ? "" : "flip"}" ${d(0.15 + i * 0.08)}>
  <div class="card" style="height:300px;padding:28px 30px;display:flex;flex-direction:column;position:relative;${on || (v.guide && !dimmed) ? "animation:glowon .5s ease-out .25s both;border-color:var(--sig)" : ""};${dimmed ? "animation:dim .5s ease-out .2s forwards" : ""}">
    <div style="display:flex;justify-content:space-between;align-items:center"><span style="font:700 52px var(--mono);color:var(--sig)">${esc(c.no)}</span><span style="font:600 22px var(--mono);color:rgba(244,241,234,.55)">${mmss(c.start)}</span></div>
    <div style="font-weight:750;font-size:38px;margin-top:22px;line-height:1.25">${esc(c.title)}</div>
    <div style="font-size:24px;line-height:1.45;margin-top:12px;color:rgba(244,241,234,.62)">${esc(c.sub)}</div>
    <div class="f" ${d(0.4)} style="position:absolute;left:30px;bottom:22px;display:flex;gap:10px;font:600 20px var(--sans)">${tags}</div>
  </div></div>`;
  }).join("")}
</div></div>`;
}

// ---------- 章节卡 ----------
function chapter(v: ChapterParams): string {
  const parts = v.parts.length ? v.parts : [v.no];
  const idx = parts.indexOf(v.no);
  return `<div class="inner dark">
<div class="z" ${d(0.05, "position:absolute;left:-20px;top:40px;font:700 540px/1 Helvetica Neue,sans-serif;letter-spacing:-.04em;color:transparent;-webkit-text-stroke:5px rgba(244,241,234,.9)")}>${esc(v.no)}</div>
<div style="position:absolute;left:760px;top:170px;right:0">
  <div class="f" ${d(0.2)} style="font:600 26px var(--mono);letter-spacing:.3em;color:rgba(244,241,234,.55)">PART ${esc(v.no)} / ${String(parts.length).padStart(2, "0")}</div>
  <div class="h e" ${d(0.3)} style="font-size:${fit([v.title], 112, 72, 880)}px;margin-top:26px">${esc(v.title)}</div>
  <div class="w" ${d(0.6)} style="width:240px;height:14px;background:var(--sig);margin:36px 0"></div>
  ${v.sub ? `<div class="sub e" ${d(0.75)}>${esc(v.sub)}</div>` : ""}
  <div class="f" ${d(1)} style="display:flex;gap:12px;margin-top:64px">${parts.map((_c, i) => `<div style="height:10px;width:${i === idx ? 120 : 56}px;border-radius:5px;background:${i < idx ? "rgba(255,90,31,.55)" : i === idx ? "var(--sig)" : "rgba(244,241,234,.18)"}"></div>`).join("")}</div>
</div></div>`;
}

// ---------- 大字结论：两种构图 ----------
function statement(v: StatementParams): string {
  const iconName = v.icon || pickIcon(plain(v.lines.join("")) + (v.sub ?? "") + (v.tag ?? ""));
  if (v.layout === "side") {
    const size = fit(v.lines, v.big ? 128 : 112, 64, 1040);
    return `<div class="inner">
<div style="position:absolute;left:0;top:0;bottom:0;width:1100px;display:flex;flex-direction:column;justify-content:center">
  ${v.tag ? `<div class="tag l" ${d(0.1)}>${esc(v.tag)}</div>` : ""}
  <div class="h" style="font-size:${size}px">${v.lines.map((l, i) => `<div class="e" ${d(0.18 + i * 0.12)}>${rich(l, 0.8 + v.lines.length * 0.12)}</div>`).join("")}</div>
  ${v.sub ? `<div class="sub e" ${d(0.6 + v.lines.length * 0.1)} style="margin-top:36px;max-width:1000px">${rich(v.sub, 1.6)}</div>` : ""}
</div>
<div class="p" ${d(0.35, "position:absolute;right:40px;top:50%;margin-top:-170px")}><div class="badge ${v.big ? "hot" : ""}">${icon(iconName, { draw: true, delay: 0.5 })}</div></div>
</div>`;
  }
  const size = fit(v.lines, v.big ? 150 : 128, 70, 1500);
  return `<div class="inner" style="display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center">
  ${v.tag ? `<div class="tag f" ${d(0.1)}>${esc(v.tag)}</div>` : ""}
  <div class="h" style="font-size:${size}px">${v.lines.map((l, i) => `<div class="z" ${d(0.12 + i * 0.14)}>${rich(l, 0.8 + v.lines.length * 0.14)}</div>`).join("")}</div>
  ${v.sub ? `<div class="sub e" ${d(0.7 + v.lines.length * 0.1)} style="margin-top:40px;max-width:1300px">${rich(v.sub, 1.6)}</div>` : ""}
</div>`;
}

// ---------- 金句 ----------
function quote(v: QuoteParams): string {
  const len = vlen(v.text);
  const size = len > 42 ? 58 : len > 28 ? 68 : 82;
  return `<div class="inner dark" style="display:flex;flex-direction:column;justify-content:center;padding:0 120px">
  ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
  <div class="p" ${d(0.1)} style="font:700 280px/0.7 var(--serif);color:var(--sig);height:140px;margin-left:-14px">“</div>
  <div class="e" ${d(0.25)} style="font-family:var(--serif);font-weight:700;font-size:${size}px;line-height:1.5;letter-spacing:.02em">${rich(v.text, 1.2)}</div>
  <div class="f" ${d(0.9)} style="margin-top:46px;display:flex;align-items:center;gap:18px;font:500 28px var(--mono);color:rgba(244,241,234,.6)"><span style="width:60px;height:2px;background:var(--sig)"></span>${esc(v.by || FIELDNOTES_ENGINE.orb.name)}</div>
</div>`;
}

// ---------- 要点：卡片阵列 ----------
function bullets(v: BulletsParams, x: SceneCtx): string {
  const n = v.items.length;
  const cols = n <= 3 ? n : n === 4 ? 4 : n === 5 ? 5 : 3;
  const ds = stag(n, x.dur, v.title || v.tag ? 0.55 : 0.3);
  const longest = Math.max(...v.items.map(vlen));
  const size = cols >= 5 ? (longest > 9 ? 28 : 32) : cols === 4 ? (longest > 12 ? 30 : 36) : longest > 16 ? 34 : 40;
  return `<div class="inner" style="display:flex;flex-direction:column;justify-content:center">
  ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
  ${v.title ? `<div class="ttl e" ${d(0.12)} style="margin-bottom:48px">${rich(v.title, 0.8)}</div>` : ""}
  <div style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:26px">
  ${v.items.map((it, i) => {
    const [k, rest] = splitKey(it);
    const di = ds[i]!;
    return `<div class="flip" ${d(di)}><div class="card" style="height:${rest ? 300 : 250}px;padding:30px;display:flex;flex-direction:column;gap:18px">
    <div style="display:flex;justify-content:space-between;align-items:center"><span style="font:700 40px var(--mono);color:var(--sig)">${two(i)}</span><span style="width:54px;height:54px;color:var(--ink2)">${icon(pickIcon(it), { draw: true, delay: di + 0.3 })}</span></div>
    <div style="font-weight:750;font-size:${size}px;line-height:1.32">${rich(k, di + 0.6)}</div>
    ${rest ? `<div style="font-size:${Math.max(24, size - 10)}px;line-height:1.45;color:var(--ink2)">${esc(rest)}</div>` : ""}
  </div></div>`;
  }).join("")}
  </div></div>`;
}

// ---------- 流程：横向管线 + 流动光点 ----------
function flow(v: FlowParams, x: SceneCtx): string {
  const n = v.steps.length;
  const ds = stag(n, x.dur, v.title || v.tag ? 0.55 : 0.3);
  const gap = n >= 5 ? 46 : 70;
  const longest = Math.max(...v.steps.map(vlen));
  const size = n >= 5 ? (longest > 12 ? 26 : 30) : longest > 14 ? 32 : 38;
  return `<div class="inner" style="display:flex;flex-direction:column;justify-content:center">
  ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
  ${v.title ? `<div class="ttl e" ${d(0.12)} style="margin-bottom:60px">${rich(v.title, 0.8)}</div>` : ""}
  <div style="display:flex;align-items:stretch;gap:${gap}px">
  ${v.steps.map((s, i) => {
    const last = i === n - 1;
    const [k, rest] = splitKey(s);
    const di = ds[i]!;
    const conn = last ? "" : `<div class="f" ${d(di + 0.3, `position:absolute;right:-${gap}px;top:50%;width:${gap}px;height:4px;margin-top:-2px;background:repeating-linear-gradient(90deg,var(--ink) 0 8px,transparent 8px 14px)`)}>
        <i style="position:absolute;top:-6px;width:16px;height:16px;border-radius:50%;background:var(--sig);margin-left:-8px;animation:flowdot 1.6s linear ${(-i * 0.4).toFixed(2)}s infinite"></i></div>`;
    return `<div class="e" ${d(di, "flex:1;position:relative")}>
    <div class="card" style="height:100%;min-height:${rest ? 280 : 220}px;padding:30px 28px;display:flex;flex-direction:column;gap:16px;${last ? "background:var(--sig);border-color:var(--sig);color:#fff" : ""}">
      <span style="font:700 34px var(--mono);${last ? "color:#fff;opacity:.85" : "color:var(--sig)"}">${two(i)}</span>
      <span style="font-weight:750;font-size:${size}px;line-height:1.3">${rich(k, di + 0.6)}</span>
      ${rest ? `<span style="font-size:${Math.max(22, size - 10)}px;line-height:1.45;opacity:.8">${esc(rest)}</span>` : ""}
    </div>${conn}</div>`;
  }).join("")}
  </div></div>`;
}

// ---------- 对比：左右两块板 + VS ----------
function compare(v: CompareParams, x: SceneCtx): string {
  const n = Math.max(v.left.items.length, v.right.items.length);
  const ds = stag(n * 2, x.dur, v.title ? 0.6 : 0.4, 0.8);
  const panel = (side: CompareParams["left"], hot: boolean) => `<div class="${hot ? "r" : "l"}" ${d(hot ? 0.3 : 0.15, "flex:1")}>
    <div class="card" style="height:100%;padding:36px 40px;${hot ? "border-color:var(--sig)" : "background:#E9E3D6;border-color:rgba(23,24,27,.25);box-shadow:none"}">
      <div style="display:inline-block;font-weight:800;font-size:42px;padding:12px 26px;border-radius:14px;margin-bottom:24px;${hot ? "background:var(--sig);color:#fff" : "background:rgba(23,24,27,.08);color:var(--ink2)"}">${esc(side.name)}</div>
      ${side.items.map((it, i) => `<div class="e" ${d(ds[i * 2 + (hot ? 1 : 0)]!)} style="display:flex;gap:18px;align-items:baseline;font-size:${vlen(it) > 11 ? 34 : 40}px;font-weight:650;line-height:1.35;padding:16px 0;border-bottom:2px ${hot ? "solid rgba(255,90,31,.3)" : "dashed rgba(23,24,27,.18)"};color:${hot ? "var(--ink)" : "var(--ink2)"}">
        <span style="font-weight:900;color:${hot ? "var(--sig)" : "var(--mute)"}">${hot ? "✓" : "×"}</span><span>${esc(it)}</span></div>`).join("")}
    </div></div>`;
  return `<div class="inner" style="display:flex;flex-direction:column;justify-content:center">
  ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
  ${v.title ? `<div class="ttl e" ${d(0.1)} style="margin-bottom:40px">${rich(v.title, 0.8)}</div>` : ""}
  <div style="display:flex;gap:70px;position:relative;align-items:stretch">${panel(v.left, false)}${panel(v.right, true)}
    <div class="p" ${d(0.5, "position:absolute;left:50%;top:50%;width:110px;height:110px;margin:-55px 0 0 -55px;border-radius:50%;background:var(--ink);color:#fff;display:flex;align-items:center;justify-content:center;font:800 40px var(--mono);box-shadow:0 12px 30px rgba(0,0,0,.25);z-index:2")}>VS</div>
  </div></div>`;
}

// ---------- 分层：等距立体板 ----------
function layers(v: LayersParams, x: SceneCtx): string {
  const n = v.items.length;
  const ds = stag(n, x.dur, v.title ? 0.6 : 0.35, 1.6);
  return `<div class="inner">
  ${v.title ? `<div class="ttl e" ${d(0.1)} style="position:absolute;left:0;top:0">${rich(v.title, 0.8)}</div>` : ""}
  <div style="position:absolute;left:40px;top:${v.title ? 150 : 90}px;width:640px;height:${n * 150 + 160}px">
  ${v.items.map((_it, i) => {
    const hot = v.hi === i;
    return `<div class="e" ${d(ds[i]!, `position:absolute;left:0;top:${i * 150}px;width:560px;height:320px`)}>
      <div style="width:100%;height:100%;transform:rotateX(58deg) rotateZ(-38deg);transform-origin:50% 50%;border-radius:26px;background:${hot ? "var(--sig)" : i % 2 ? "#E7E0D2" : "var(--card)"};border:3px solid ${hot ? "var(--sig)" : "var(--ink)"};box-shadow:0 ${30 + i * 4}px 0 -4px ${hot ? "#C9431A" : "#CFC6B5"}, 0 50px 60px rgba(60,45,25,.18)"></div></div>`;
  }).reverse().join("")}
  </div>
  <div style="position:absolute;left:820px;right:0;top:${v.title ? 150 : 80}px;display:flex;flex-direction:column;gap:30px">
  ${v.items.map((it, i) => {
    const hot = v.hi === i;
    const [k, rest] = splitKey(it);
    return `<div class="r" ${d(ds[i]! + 0.15, "display:flex;gap:26px;align-items:flex-start")}>
      <span style="font:700 36px var(--mono);color:${hot ? "var(--sig)" : "var(--mute)"};margin-top:6px">${two(i)}</span>
      <div><div style="font-weight:800;font-size:50px;${hot ? "color:var(--sig)" : ""}">${esc(k)}</div>${rest ? `<div style="font-size:34px;line-height:1.45;color:var(--ink2);margin-top:6px">${esc(rest)}</div>` : ""}</div></div>`;
  }).join("")}
  </div></div>`;
}

// ---------- 对话：手机聊天界面 ----------
function chat(v: ChatParams, x: SceneCtx): string {
  const ds = stag(v.msgs.length, x.dur, 0.6, 2.2);
  const mine = (m: ChatParams["msgs"][number]) => (m.side ?? (m.who === "我" ? "r" : "l")) === "r";
  return `<div class="inner">
  <div class="p" ${d(0.05, "position:absolute;left:150px;top:-20px;width:520px;height:760px;border-radius:56px;background:var(--ink);padding:18px;box-shadow:0 40px 80px rgba(40,30,15,.25)")}>
    <div style="width:100%;height:100%;border-radius:42px;background:#EDE7DC;overflow:hidden;position:relative">
      <div style="height:96px;background:var(--card);border-bottom:2px solid rgba(23,24,27,.1);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:28px">${esc(v.title || "工作沟通")}</div>
      <div style="padding:26px 24px;display:flex;flex-direction:column;gap:22px">
      ${v.msgs.map((m, i) => {
    const me = mine(m);
    return `<div class="p" ${d(ds[i]!, `align-self:${me ? "flex-end" : "flex-start"};max-width:400px;transform-origin:${me ? "right" : "left"} bottom`)}>
          <div style="font:500 18px var(--mono);color:var(--mute);margin:0 8px 6px;text-align:${me ? "right" : "left"}">${esc(m.who)}</div>
          <div style="font-size:30px;line-height:1.42;font-weight:600;padding:18px 24px;border-radius:${me ? "24px 24px 6px 24px" : "24px 24px 24px 6px"};background:${me ? "var(--sig)" : "#fff"};color:${me ? "#fff" : "var(--ink)"}">${esc(m.text)}</div></div>`;
  }).join("")}
      </div></div></div>
  <div style="position:absolute;left:820px;right:0;top:120px">
    <div class="tag l" ${d(0.3)}>${esc(v.tag || "现场对话")}</div>
    ${v.msgs.map((m, i) => `<div class="e" ${d(ds[i]! + 0.1)} style="font-family:var(--serif);font-weight:700;font-size:${v.msgs.length > 2 ? 50 : 60}px;line-height:1.45;margin-bottom:26px;color:${mine(m) ? "var(--sig)" : "var(--ink)"}">“${esc(m.text)}”</div>`).join("")}
  </div></div>`;
}

// ---------- 概念卡：插画 + 释义 ----------
function term(v: TermParams): string {
  const iconName = v.icon || TERM_ICON[v.en] || pickIcon(v.def);
  const enSize = Math.min(130, Math.floor(1000 / Math.max(1, vlen(v.en) * 0.95)));
  return `<div class="inner">
  <div class="p" ${d(0.1, "position:absolute;left:30px;top:50%;margin-top:-210px")}><div class="badge hot" style="width:420px;height:420px">${icon(iconName, { draw: true, delay: 0.4 }).replace("<svg", '<svg style="width:210px;height:210px"')}</div></div>
  <div style="position:absolute;left:600px;right:0;top:50%;transform:translateY(-50%)">
    <div class="tag l" ${d(0.15)}>${esc(v.tag || "概念卡")}</div>
    <div class="e" ${d(0.25)} style="font:700 ${enSize}px/1.05 var(--mono);letter-spacing:-.01em">${esc(v.en)}</div>
    ${v.zh ? `<div class="e" ${d(0.4)} style="font-size:54px;font-weight:750;color:var(--sig);margin-top:18px">${esc(v.zh)}</div>` : ""}
    <div class="w" ${d(0.6)} style="height:3px;background:var(--ink);margin:36px 0 32px;width:880px"></div>
    <div class="e" ${d(0.7)} style="font-size:${vlen(v.def) > 18 ? 48 : 56}px;line-height:1.4;font-weight:750">${rich(v.def, 1.3)}</div>
    ${v.eg ? `<div class="e" ${d(1.1)} style="margin-top:34px;max-width:960px;border:2.5px dashed var(--ink2);border-radius:16px;padding:22px 28px;background:rgba(251,249,244,.6)">
      <div style="font:600 22px var(--mono);color:var(--mute);letter-spacing:.1em;margin-bottom:8px">像这样理解</div>
      <div style="font-size:36px;line-height:1.5;color:var(--ink2)">${esc(v.eg)}</div></div>` : ""}
  </div></div>`;
}

// ---------- 大数字 ----------
function number(v: NumberParams): string {
  const num = Number(String(v.value).replace(/[^\d.]/g, "")) || 0;
  const suffix = String(v.value).replace(/[\d.,]/g, "");
  return `<div class="inner" style="display:flex;align-items:center;gap:90px">
  <div style="flex:1">
    ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
    <div class="p" ${d(0.1)} style="display:flex;align-items:baseline;gap:20px"><span data-count="${num}" data-delay="0.2" data-dur="1.8" data-suffix="${esc(suffix)}" style="font:800 280px/1 var(--sans);color:var(--sig);letter-spacing:-.04em">0</span>${v.unit ? `<span style="font-size:90px;font-weight:800">${esc(v.unit)}</span>` : ""}</div>
    <div class="e" ${d(0.5)} style="font-size:56px;font-weight:750;margin-top:30px">${rich(v.label, 1.4)}</div>
    ${v.sub ? `<div class="sub e" ${d(0.8)} style="margin-top:20px">${esc(v.sub)}</div>` : ""}
  </div>
  <div class="f" ${d(0.6, "width:420px;height:520px;position:relative")}>
    ${Array.from({ length: 24 }, (_, i) => `<div style="position:absolute;left:${(i % 6) * 72}px;top:${Math.floor(i / 6) * 128}px;width:60px;height:100px;border-radius:12px;border:2.5px solid ${i % 5 === 0 ? "var(--sig)" : "var(--ink)"};background:${i % 5 === 0 ? "var(--sig)" : "var(--card)"};animation:pop .4s var(--back) ${(0.6 + i * 0.06).toFixed(2)}s both"><div style="margin:18px 10px;height:6px;border-radius:3px;background:${i % 5 === 0 ? "#fff" : "var(--mute)"};opacity:.6"></div><div style="margin:0 10px;height:6px;width:60%;border-radius:3px;background:${i % 5 === 0 ? "#fff" : "var(--mute)"};opacity:.4"></div></div>`).join("")}
  </div></div>`;
}

// ---------- 柱状图（真实数据） ----------
function bars(v: BarsParams, x: SceneCtx): string {
  const max = Math.max(...v.items.map((it) => it.value), 1e-9);
  const ds = stag(v.items.length, x.dur, 0.5, 0.5);
  const foot = [v.note, v.source].filter(Boolean).join(" · ");
  return `<div class="inner">
  <div class="ttl e" ${d(0.05)}>${esc(v.title)}</div>
  <div style="margin-top:46px;display:flex;flex-direction:column;gap:18px">
  ${v.items.map(({ label, value }, i) => {
    const hot = v.hi != null ? v.hi === i : i === 0;
    const pct = ((value / max) * 100).toFixed(1);
    const di = ds[i]!;
    return `<div style="display:flex;align-items:center;gap:30px">
      <div class="l" ${d(di)} style="width:240px;text-align:right;font-weight:700;font-size:38px;${hot ? "color:var(--sig)" : ""}">${esc(label)}</div>
      <div style="flex:1;height:58px;position:relative">
        <div style="position:absolute;left:0;top:0;bottom:0;width:${pct}%;border-radius:10px;background:${hot ? "var(--sig)" : i % 2 ? "#2B4C7E" : "var(--ink)"};transform-origin:left;animation:grow .9s var(--ease) ${di.toFixed(2)}s both"></div>
        <span class="f" ${d(di + 0.5, `position:absolute;left:calc(${pct}% + 18px);top:6px;font:700 36px var(--mono)`)} data-count="${value}" data-delay="${(di + 0.2).toFixed(2)}" data-dur="0.9">0</span>
      </div></div>`;
  }).join("")}
  </div>
  ${foot ? `<div class="f" ${d(1.2)} style="margin-top:30px;font:500 24px var(--mono);color:var(--mute)">* ${esc(foot)}</div>` : ""}
</div>`;
}

// ---------- 枢纽图：数据汇到一处 ----------
function hub(v: HubParams, x: SceneCtx): string {
  const n = v.nodes.length;
  const R = 300, cx = 820, cy = 390;
  const ds = stag(n, x.dur, 0.6, 0.6);
  return `<div class="inner">
  ${v.title ? `<div class="ttl e" ${d(0.05)} style="position:absolute;left:0;top:-10px;font-size:48px">${esc(v.title)}</div>` : ""}
  ${v.nodes.map((t, i) => {
    const a = ((-90 + (360 / n) * i) * Math.PI) / 180;
    const nx = cx + R * 1.55 * Math.cos(a), ny = cy + 30 + R * Math.sin(a);
    const len = Math.hypot(nx - cx, ny - cy - 30) - 150;
    const ang = (Math.atan2(cy + 30 - ny, cx - nx) * 180) / Math.PI;
    return `<div class="f" ${d(ds[i]! + 0.2, `position:absolute;left:${nx}px;top:${ny}px;width:${len}px;height:3px;transform-origin:0 50%;transform:rotate(${ang}deg) translateX(110px);background:repeating-linear-gradient(90deg,rgba(23,24,27,.5) 0 8px,transparent 8px 14px)`)}>
        <i style="position:absolute;left:0;top:-6px;width:14px;height:14px;border-radius:50%;background:var(--sig);--len:${(len - 110).toFixed(0)}px;animation:spoke 1.8s linear ${(-i * 0.3).toFixed(2)}s infinite"></i></div>
      <div class="p" ${d(ds[i]!, `position:absolute;left:${nx - 130}px;top:${ny - 46}px;width:260px;height:92px`)}><div class="card" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:32px;border-radius:46px">${esc(t)}</div></div>`;
  }).join("")}
  <div class="p" ${d(0.25, `position:absolute;left:${cx - 140}px;top:${cy + 30 - 140}px;width:280px;height:280px;border-radius:50%;background:var(--sig);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;box-shadow:0 0 0 18px rgba(255,90,31,.15),0 30px 60px rgba(255,90,31,.3)`)}>
    <div style="width:80px;height:80px">${icon("hub", { draw: true, delay: 0.5 })}</div><div style="font-weight:800;font-size:36px;margin-top:10px;line-height:1.25;padding:0 20px">${esc(v.center)}</div></div>
</div>`;
}

// ---------- 案例档案 ----------
function casefile(v: CasefileParams, x: SceneCtx): string {
  const ds = stag(v.rows.length, x.dur, 0.6, 1.1);
  const color = colorVar(v.stampColor);
  return `<div class="inner">
  <div class="p" ${d(0.05, "position:absolute;left:180px;right:180px;top:10px;bottom:30px")}>
    <div style="position:absolute;left:60px;top:-46px;width:300px;height:60px;border-radius:18px 18px 0 0;background:#D8B97A;border:3px solid var(--ink);border-bottom:0;font:700 24px var(--mono);display:flex;align-items:center;justify-content:center">CASE FILE</div>
    <div style="position:absolute;inset:0;border-radius:24px;background:#E8CF98;border:3px solid var(--ink);box-shadow:0 30px 60px rgba(60,45,25,.2)"></div>
    <div style="position:absolute;left:44px;right:44px;top:40px;bottom:40px;border-radius:12px;background:var(--card);border:2px solid rgba(23,24,27,.3);padding:34px 48px;transform:rotate(-.6deg)">
      <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid var(--ink);padding-bottom:18px;margin-bottom:10px">
        <div style="font:700 30px var(--mono);letter-spacing:.06em">${esc(v.tag)}</div><div style="width:46px;height:46px;color:var(--mute)">${icon("paper")}</div></div>
      ${v.rows.map(({ k, v: val }, i) => `<div class="l" ${d(ds[i]!)} style="display:flex;gap:40px;padding:20px 0;border-bottom:2px dashed rgba(23,24,27,.2)">
        <div style="font:600 26px/1.6 var(--mono);color:var(--mute);width:200px;flex:none">${esc(k)}</div><div style="font-size:40px;line-height:1.4;font-weight:700">${rich(val, ds[i]! + 0.5)}</div></div>`).join("")}
    </div>
    ${v.stamp ? `<div class="st" style="--r:-10deg;--d:${(x.dur * 0.6).toFixed(2)}s;position:absolute;right:60px;bottom:60px;border:8px double ${color};color:${color};font-weight:900;font-size:66px;padding:14px 34px;border-radius:12px;background:rgba(251,249,244,.85)">${esc(v.stamp)}</div>` : ""}
  </div></div>`;
}

// ---------- 循环：轨道 + 运行光点 ----------
function loop(v: LoopParams, x: SceneCtx): string {
  const R = 270, cx = 1040, cy = 360;
  const pos = [[cx, cy - R], [cx + R, cy], [cx, cy + R], [cx - R, cy]] as const;
  const ds = stag(4, x.dur, 0.5, 1.2);
  const head = v.title || v.center;
  return `<div class="inner">
  <div style="position:absolute;left:0;top:50%;transform:translateY(-50%);width:560px">
    ${v.tag ? `<div class="tag l" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
    <div class="h e" ${d(0.1)} style="font-size:${fit([head], 84, 56, 560)}px">${esc(head)}</div>
    <div class="f" ${d(0.6)} style="margin-top:34px;display:flex;flex-direction:column;gap:12px">${v.nodes.map((t, i) => `<div style="font-size:34px;font-weight:650;color:var(--ink2)"><span style="font:700 26px var(--mono);color:var(--sig);margin-right:14px">${two(i)}</span>${esc(t)}</div>`).join("")}</div>
  </div>
  <svg style="position:absolute;left:0;top:0;width:1640px;height:712px;overflow:visible">
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="rgba(23,24,27,.15)" stroke-width="3" stroke-dasharray="10 12"/>
    <circle class="dr" style="--d:0.4s;animation-duration:1.6s" cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="var(--sig)" stroke-width="8" stroke-linecap="round" pathLength="1" transform="rotate(-90 ${cx} ${cy})"/>
  </svg>
  <div data-orbit="${cx},${cy},${R},5" style="position:absolute;left:0;top:0;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;background:#fff;border:6px solid var(--sig);box-shadow:0 0 0 10px rgba(255,90,31,.2)"></div>
  <div class="p" ${d(0.3, `position:absolute;left:${cx - 140}px;top:${cy - 70}px;width:280px;height:140px;display:flex;align-items:center;justify-content:center;text-align:center;font-weight:850;font-size:${vlen(v.center) > 4 ? 44 : 56}px;color:var(--sig)`)}>${esc(v.center)}</div>
  ${v.nodes.map((t, i) => `<div class="p" ${d(ds[i]!, `position:absolute;left:${pos[i]![0] - 130}px;top:${pos[i]![1] - 50}px;width:260px;height:100px`)}><div class="card" style="width:100%;height:100%;border-radius:50px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${vlen(t) > 4 ? 32 : 40}px;${i === 0 ? "background:var(--ink);color:#fff;border-color:var(--ink)" : ""}">${esc(t)}</div></div>`).join("")}
</div>`;
}

// ---------- 印章 ----------
function stamp(v: StampParams): string {
  const color = colorVar(v.color);
  return `<div class="inner" style="display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
  ${v.tag ? `<div class="tag f" ${d(0.05)}>${esc(v.tag)}</div>` : ""}
  <div style="position:relative">
    ${Array.from({ length: 10 }, (_, i) => `<i style="position:absolute;left:${50 + 46 * Math.cos(i * 0.63)}%;top:${50 + 60 * Math.sin(i * 0.63)}%;width:${8 + (i % 3) * 5}px;height:${8 + (i % 3) * 5}px;border-radius:50%;background:${color};opacity:0;animation:fade .3s ease-out .55s forwards"></i>`).join("")}
    <div class="st" style="--r:-6deg;--d:.25s;border:14px double ${color};color:${color};font-weight:900;font-size:${fit([v.text], 150, 90, 1100)}px;padding:30px 70px;border-radius:20px">${esc(v.text)}</div>
  </div>
  ${v.sub ? `<div class="sub e" ${d(0.8)} style="margin-top:70px;max-width:1300px">${rich(v.sub, 1.5)}</div>` : ""}
</div>`;
}

// ---------- 时间线（横向） ----------
function timeline(v: TimelineParams, x: SceneCtx): string {
  const n = v.items.length;
  const ds = stag(n, x.dur, 0.5, 2);
  return `<div class="inner">
  ${v.title ? `<div class="ttl e" ${d(0.05)}>${esc(v.title)}</div>` : ""}
  <div style="position:absolute;left:0;right:0;top:336px;height:6px;background:rgba(23,24,27,.12);border-radius:3px"></div>
  <div style="position:absolute;left:0;right:0;top:336px;height:6px;background:var(--sig);border-radius:3px;transform-origin:left;animation:grow ${(x.dur * 0.7).toFixed(2)}s linear .3s both"></div>
  <div style="position:absolute;left:0;right:0;top:150px;display:grid;grid-template-columns:repeat(${n},1fr);gap:40px">
  ${v.items.map((it, i) => `<div class="e" ${d(ds[i]!, "position:relative")}>
      <div style="font:800 68px 'Helvetica Neue',sans-serif;color:var(--sig)">${esc(it.y)}</div>
      <div style="position:absolute;top:166px;left:0;width:42px;height:42px;border-radius:50%;background:${i === n - 1 ? "var(--sig)" : "var(--card)"};border:5px solid var(--ink)"></div>
      <div style="margin-top:150px;font-size:36px;line-height:1.45;font-weight:700;text-wrap:balance">${esc(it.t)}</div></div>`).join("")}
  </div>
</div>`;
}

// ---------- 清单（剪贴板） ----------
function checklist(v: ChecklistParams, x: SceneCtx): string {
  const from = Math.min(v.from, v.items.length);
  const live = v.items.length - from;
  const ds = stag(live, x.dur, 0.5, 1.8);
  return `<div class="inner">
  <div class="${from ? "" : "p"}" ${d(0.05, "position:absolute;left:220px;right:220px;top:-10px;bottom:20px")}>
    <div style="position:absolute;left:50%;top:-24px;width:220px;height:56px;margin-left:-110px;border-radius:14px;background:var(--ink);z-index:2"></div>
    <div class="card" style="position:absolute;inset:0;padding:60px 70px 40px;background:var(--card)">
      ${v.title ? `<div style="font-weight:800;font-size:50px;margin-bottom:30px">${rich(v.title, from ? 0 : 0.8)}</div>` : ""}
      ${v.items.map((it, i) => {
    const on = i >= from;
    const di = on ? ds[i - from]! : 0;
    const dim = v.focus != null && v.focus !== i;
    return `<div class="${on ? "l" : ""}" ${d(di, `display:flex;gap:30px;align-items:center;padding:20px 0;border-bottom:2px dashed rgba(23,24,27,.16);${dim ? "animation:dim .4s ease-out .1s forwards" : ""}`)}>
        <svg width="62" height="62" viewBox="0 0 62 62" style="flex:none"><rect x="3" y="3" width="56" height="56" rx="12" fill="#fff" stroke="var(--ink)" stroke-width="4"/>
        <path d="M15 32 L27 44 L48 18" stroke="var(--sig)" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round" pathLength="1" ${on ? `class="dr" style="--d:${(di + 0.35).toFixed(2)}s;animation-duration:.45s"` : ""}/></svg>
        <div style="font-size:${vlen(it) > 18 ? 36 : 42}px;font-weight:700;line-height:1.35">${esc(it)}</div></div>`;
  }).join("")}
    </div></div></div>`;
}

// ---------- 结尾 ----------
function end(v: EndParams): string {
  return `<div class="inner dark">
  <div style="position:absolute;left:0;top:40px;width:820px">
    ${v.title ? `<div class="h e" ${d(0.1)} style="font-size:130px">${esc(v.title)}</div>` : ""}
    <div class="sub e" ${d(0.35)} style="margin-top:24px;font-size:40px">${esc(v.sub ?? "")}</div>
    ${v.cta ? `<div class="p" ${d(1.4)} style="margin-top:56px;display:inline-flex;align-items:center;gap:18px;background:var(--sig);color:#fff;font-size:42px;font-weight:800;padding:22px 44px;border-radius:999px">${icon("bookmark").replace("<svg", '<svg style="width:44px;height:44px"')} ${esc(v.cta)}</div>` : ""}
  </div>
  ${v.keys.length ? `<div style="position:absolute;right:0;top:20px;width:720px">
    ${v.keysLabel ? `<div class="f" ${d(0.4)} style="font:600 26px var(--mono);color:rgba(244,241,234,.55);margin-bottom:20px;letter-spacing:.08em">${esc(v.keysLabel)}</div>` : ""}
    ${v.keys.map((k, i) => `<div class="r" ${d(0.55 + i * 0.16, "margin-bottom:16px")}><div class="card" style="padding:20px 28px;font-size:34px;font-weight:700;display:flex;gap:20px;align-items:center"><span style="font:700 28px var(--mono);color:var(--sig)">${two(i)}</span>${esc(k)}</div></div>`).join("")}
  </div>` : ""}</div>`;
}

/** Scene builders by layout id. */
export const SCENES = {
  opener, toc, chapter, statement, quote, bullets, flow, compare, layers, chat, term, number, bars, hub, casefile, loop, stamp, timeline, checklist, end,
} satisfies Record<string, (v: never, x: SceneCtx) => string>;

export type SceneType = keyof typeof SCENES;

/** Layouts drawn on the night background (the others on paper). */
export const DARK_SCENES: ReadonlySet<string> = new Set(["opener", "toc", "chapter", "quote", "end"]);

/** Looping motion keeps running when a shot continues (`hold`); every other animation is shown finished. */
export const LIVE_ANIMATIONS = ["glowon", "dim", "float", "pulse", "flowdot", "spoke", "spin", "blink", "ring", "lift"];
