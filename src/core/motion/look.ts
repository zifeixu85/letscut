import { luminance } from "./themes.ts";
import type { StyleSpec } from "./style.ts";

/**
 * 画面质感层（第三轮：要有光、颗粒、暗角）：每一镜都加，所有镜头同一个样子。
 * - 暗角：四周压暗一点（深色底压黑，浅色底压一点暖灰），视线往中间收。
 * - 颗粒：一张 256×256 的固定种子噪点，每一帧换个偏移（按帧号算，可复现）。
 * 写页面的 AI 不用自己做这两样，专心做光和体积。
 */
export function filmLook(style: StyleSpec, size: { width: number; height: number }, fps = 30): string {
  const dark = luminance(style.colors.bg) < 0.25;
  const edge = dark ? "rgba(0,0,0,0.55)" : "rgba(60,48,36,0.18)";
  const grain = dark ? 0.06 : 0.045;
  return `<div data-motion-look style="position:absolute;inset:0;pointer-events:none;z-index:2147482000;background:radial-gradient(ellipse 75% 70% at 50% 45%, transparent 55%, ${edge} 100%)"></div>
<canvas data-motion-look id="motion-grain" width="${size.width}" height="${size.height}" style="position:absolute;inset:0;pointer-events:none;z-index:2147482001;opacity:${grain};mix-blend-mode:${dark ? "screen" : "multiply"}"></canvas>
<script>(() => {
  const cv = document.getElementById("motion-grain"), g = cv.getContext("2d");
  const tile = document.createElement("canvas"); tile.width = tile.height = 256;
  const tg = tile.getContext("2d"), img = tg.createImageData(256, 256), r = motion.rng(1234);
  for (let i = 0; i < img.data.length; i += 4) { const v = Math.floor(r() * 255); img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255; }
  tg.putImageData(img, 0, 0);
  const pat = g.createPattern(tile, "repeat");
  motion.add({ seek(t) {
    const f = Math.round(t * ${fps}), rr = motion.rng(f + 1);
    g.setTransform(1, 0, 0, 1, Math.floor(rr() * 256), Math.floor(rr() * 256));
    g.fillStyle = pat; g.fillRect(-256, -256, cv.width + 512, cv.height + 512);
  } });
})();</script>`;
}
