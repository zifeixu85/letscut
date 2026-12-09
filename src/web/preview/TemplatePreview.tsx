import { useEffect, useMemo, useRef, useState } from "react";
import { t as tr } from "../../core/i18n/index.ts";
import { buildVisualHtml, templateInfo } from "../../core/visuals/templates.ts";
import { LiveGraphic } from "./LiveGraphic.tsx";

/** Sample content for each template, so a gallery card shows something real before the user types. */
export const SAMPLE_PARAMS: Record<string, Record<string, unknown>> = {
  counter: { title: "转化率提升", items: [{ label: "上线新版之后", value: 3 }], unit: "倍" },
  bar: { title: "各渠道新增用户", subtitle: "单位：万人", unit: "万", items: [{ label: "抖音", value: 120 }, { label: "小红书", value: 86 }, { label: "视频号", value: 64 }, { label: "B站", value: 31 }] },
  line: { title: "月活增长", unit: "万", items: [{ label: "1月", value: 20 }, { label: "2月", value: 32 }, { label: "3月", value: 30 }, { label: "4月", value: 58 }, { label: "5月", value: 96 }] },
  donut: { title: "新用户来源", unit: "%", items: [{ label: "来自抖音", value: 60 }] },
  compare: { title: "用户规模", unit: "万", items: [{ label: "去年", value: 120 }, { label: "今年", value: 300 }] },
  timeline: { title: "发展历程", items: [{ label: "2021", value: 2021, note: "开始做" }, { label: "2023", value: 2023, note: "开始盈利" }, { label: "2025", value: 2025, note: "用户破千万" }] },
  title: { title: "这一年我们做对了什么", subtitle: "增长复盘", kicker: "第 1 期" },
  lowerthird: { name: "林夏", role: "产品负责人" },
  chapter: { index: "01", title: "重做新手引导", subtitle: "第一步" },
  emphasis: { text: "先让 AI 学习，再改成你自己的", highlight: "你自己的" },
  list: { title: "三个关键动作", items: ["重做新手引导", "客服 15 分钟响应", "持续复盘数据"] },
};

interface Props {
  template: string;
  params?: Record<string, unknown>;
  style?: string;
  /** canvas the graphic is built for */
  width: number;
  height: number;
  /** seconds into the graphic to show; omit to loop the animation */
  at?: number;
  /** a frame of the video behind it (poster URL) */
  backdrop?: string;
  className?: string;
  title?: string;
}

/** A template drawn live at a scaled-down size: still at `at`, or looping its animation on hover. */
export function TemplatePreview({ template, params, style, width, height, at, backdrop, className, title }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState(false);
  const [t, setT] = useState(at ?? 2.4);
  const seconds = templateInfo(template)?.seconds ?? 4;
  const html = useMemo(() => {
    try { return buildVisualHtml({ template, params: params ?? SAMPLE_PARAMS[template] ?? {}, style }, { width, height }, seconds); } catch { return ""; }
  }, [template, params, style, width, height, seconds]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // hover plays the entrance; otherwise the settled frame
  useEffect(() => {
    if (!hover && at === undefined) { setT(2.4); return; }
    if (!hover) { setT(at!); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = () => { setT(((performance.now() - t0) / 1000) % Math.max(1, seconds - 0.6)); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [hover, at, seconds]);
  return (
    <div ref={box} className={`vz-tpl-preview ${className ?? ""}`} style={{ aspectRatio: `${width} / ${height}`, backgroundImage: backdrop ? `url(${backdrop})` : undefined }}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} title={title}>
      {w > 0 && html ? <LiveGraphic html={html} width={width} height={height} t={t} scale={w / width} title={title} /> : null}
      {!html && <span className="vz-tpl-error">{tr("editor.template.incomplete")}</span>}
    </div>
  );
}
