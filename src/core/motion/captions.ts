import { isTall, type Size } from "../safe-area.ts";
import { json } from "./templates/kit.ts";
import { onMain, type StyleSpec } from "./style.ts";
import { captionLines, type CharTime } from "./voice.ts";

/**
 * 跟着配音走的字幕层，注入到每一镜的页面里（所有镜头的字幕同一个样子）。字幕的位置是固定的「字幕带」，写页面的 AI 不在
 * 这里放重要的东西。带 data-motion-caption，检查时不把它当画面上的字。
 */

/** 字幕带（画布 px）：竖屏在平台底部文案区上面，横屏在底部 */
export function captionBand(size: Size): { top: number; bottom: number } {
  const { height: H } = size;
  return isTall(size) ? { top: Math.round(H * 0.66), bottom: Math.round(H * 0.76) } : { top: Math.round(H * 0.83), bottom: Math.round(H * 0.95) };
}

/** 字幕最小字号（短边 1080 时的 px）：没有配音的版本全靠字幕读旁白，手机上要一眼读得清 */
export const CAPTION_MIN = 46;

export function captionLayer(text: string, chars: CharTime[], style: StyleSpec, size: Size): string {
  const u = Math.min(size.width, size.height) / 1080;
  const band = captionBand(size);
  const lines = captionLines(text, chars, isTall(size) ? 14 : 22);
  const fs = Math.round(Math.max(style.sizes.caption, CAPTION_MIN) * u);
  // 样式放进 <style>：字体名带引号，写在 style 属性里会把属性截断
  const css = `[data-motion-caption]{position:absolute;left:${Math.round(size.width * 0.06)}px;right:${Math.round(size.width * (isTall(size) ? 0.12 : 0.06))}px;top:${band.top}px;height:${band.bottom - band.top}px;display:flex;align-items:center;justify-content:center;z-index:2147483000;pointer-events:none}
#motion-caption{font-family:${style.fonts.body};font-weight:600;font-size:${fs}px;line-height:1.35;color:${style.colors.ink};text-align:center;padding:${Math.round(8 * u)}px ${Math.round(18 * u)}px;border-radius:${Math.round(10 * u)}px;background:color-mix(in srgb, ${style.colors.bg} 72%, transparent);text-wrap:balance}`;
  return `<style>${css.replace(/<\//g, "<\\/")}</style><div data-motion-caption><span id="motion-caption"></span></div>
<script>(() => {
  const lines = ${json(lines)};
  const el = document.getElementById("motion-caption");
  motion.add({ seek(t) {
    const l = lines.find((x, k) => t >= x.start - 0.05 && (t < x.end || k === lines.length - 1));
    el.textContent = l ? l.text : "";
    el.style.visibility = l ? "visible" : "hidden";
  } });
})();</script>`;
}

/** 把字幕层放进页面（</body> 前；没有就放在最后） */
export function withCaptions(html: string, layer: string): string {
  return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${layer}</body>`) : `${html}${layer}`;
}

export { onMain };
