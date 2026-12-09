import { useEffect, useRef, useState } from "react";
import { contrast, parseColor, type Rgb } from "../contrast.ts";

/**
 * 小标签的选中（.chip.on）：定了方案一——正文色字 + 浅主色底 + 主色描边（以前主色字压浅主色底，亮色只有 3.9:1）。
 * 小标签用的是应用里真出现的几种，下面写着页面上实测的对比度，并排一个分段控件做参照。
 */

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const gam = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
/** a computed colour (rgb() or oklch(), maybe translucent) as linear sRGB plus its alpha */
function read(css: string): [Rgb, number] | null {
  const a = Number(css.match(/\/\s*([\d.]+)\s*\)$/)?.[1] ?? css.match(/^rgba\([^)]*,\s*([\d.]+)\)$/)?.[1] ?? 1);
  if (css.startsWith("rgb")) { const n = css.match(/[\d.]+/g)!.map(Number); return [[lin(n[0]! / 255), lin(n[1]! / 255), lin(n[2]! / 255)], a]; }
  const c = parseColor(css.replace(/\/\s*[\d.]+\s*\)$/, ")"));
  return c ? [c, a] : null;
}
/** text colour against what is under it: the element's fill laid on the nearest opaque fill above it */
function ratio(el: HTMLElement): number | null {
  const fg = read(getComputedStyle(el).color);
  const layers: Array<[Rgb, number]> = [];
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    const bg = read(getComputedStyle(n).backgroundColor);
    if (bg && bg[1] > 0) { layers.push(bg); if (bg[1] >= 1) break; }
  }
  if (!fg || !layers.length) return null;
  let under = layers.pop()![0];
  for (const [c, a] of layers.reverse()) under = [0, 1, 2].map((i) => lin(gam(c[i]!) * a + gam(under[i]!) * (1 - a))) as unknown as Rgb;
  return contrast(fg[0], under);
}

function Chips() {
  return (
    <div className="gl-chip-rows">
      <div><small>筛选（切片台 · 去掉哪些）</small><span className="gl-chip-line"><button className="chip on">去口癖</button><button className="chip on">去停顿</button><button className="chip link">去重复</button></span></div>
      <div><small>筛选（切片台 · 候选）</small><span className="gl-chip-line"><button className="chip on">章节：为什么要学 AI ✕</button></span></div>
      <div><small>挑一个（字幕样式）</small><span className="gl-chip-line"><button className="chip on">大字描边</button><button className="chip link">底条</button><button className="chip link">卡拉 OK</button></span></div>
      <div><small>状态（转场 · 多语言台）</small><span className="gl-chip-line"><span className="chip on">当前切点在用</span><span className="chip on">还有成片在生成</span></span></div>
      <div><small>参照：分段控件</small><span className="gl-chip-line"><span className="seg sm"><button className="on">按分数</button><button>按时间</button></span></span></div>
    </div>
  );
}

function Column({ cls, title, note }: { cls: string; title: string; note: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState("");
  useEffect(() => {
    const t = setTimeout(() => {
      const on = box.current?.querySelector<HTMLElement>(".chip.on");
      const seg = box.current?.querySelector<HTMLElement>(".seg button.on");
      const r = on && ratio(on);
      const s = seg && ratio(seg);
      setLine(`选中小标签的字 ${r ? r.toFixed(2) : "?"}:1${r && r < 4.5 ? "（不够 4.5）" : ""} · 分段选中 ${s ? s.toFixed(2) : "?"}:1`);
    }, 500);
    return () => clearTimeout(t);
  }, []);
  return (
    <div ref={box} className={`gl-chip-col ${cls}`}>
      <h3 className="gl-chip-h">{title}</h3>
      <p className="gl-chip-note">{note}</p>
      <Chips />
      <p className="gl-chip-ratio" data-testid={`gl-chip-ratio-${cls}`}>{line}</p>
    </div>
  );
}

export function ChipOnSection() {
  return (
    <section className="gl-sec" data-testid="gl-chip-on">
      <h2>小标签的选中 <code>.chip.on</code></h2>
      <div className="gl-chip-compare">
        <Column cls="gl-chip-now" title="正文色字 + 浅主色底 + 主色描边" note="方案一：一组里选中了哪几个，和卡片选中、「正在用」同一类；实心主色留给分段这种几个里选一个" />
      </div>
    </section>
  );
}
