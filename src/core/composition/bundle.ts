import { z } from "zod";

/**
 * A code composition: a page the AI (or a person) wrote — styles, body, scripts — plus its data, played on the
 * timeline as one picture. The source is data in the project; the page is bundled from it, so it can be read,
 * changed and rebuilt, and it has no length or size limit of its own.
 *
 * The time contract is the editor's (same as every motion graphic): before each frame the preview and the export
 * renderer pause every CSS animation and set its time to the frame's time, then call `window.render(t)`.
 * So a page must draw frame t from t and its data alone (no clocks, no unseeded randomness, no network).
 *
 * The bundle adds `window.AICUT`: the data, the clip's time `now`, the time `offset` of this piece (an export
 * renders a long composition in pieces: page time = t + offset), and `place(animations, start, finished?)` for
 * pages that mount elements while playing — it shifts the new CSS animations so they start at page time
 * `start` (or shows them finished), which both renderers then keep.
 */

export const CompositionSource = z.object({
  /** the size the page is designed for; other canvases get it scaled to fit */
  design: z.object({ width: z.number().int().min(16).max(8192), height: z.number().int().min(16).max(8192) }),
  /** the page paints every pixel (export as plain video instead of video with transparency) */
  opaque: z.boolean().default(false),
  css: z.string().default(""),
  body: z.string().default(""),
  /** scripts in order; one of them defines window.render(t) */
  scripts: z.array(z.object({ name: z.string().min(1).max(80), code: z.string() })).default([]),
  /** whatever the scripts read (as window.AICUT.data) */
  data: z.unknown().optional(),
  /** also expose the data under this global name (e.g. DATA for a page written before AICUT) */
  dataGlobal: z.string().regex(/^[A-Za-z_$][\w$]*$/).optional(),
  title: z.string().max(80).optional(),
});
export type CompositionSource = z.infer<typeof CompositionSource>;

export const COMPOSITION_TEMPLATE = "composition";

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:">`;

/** Text inside <script> must not close the element early. */
const scriptSafe = (s: string) => s.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
const jsonSafe = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));

export interface BundleOptions {
  /** page time of this piece's t = 0 (seconds) */
  offset?: number;
  fps?: number;
}

/** The composition as one self-contained page for a canvas and length. */
export function bundleComposition(src: CompositionSource, canvas: { width: number; height: number }, seconds: number, o: BundleOptions = {}): string {
  const k = Math.min(canvas.width / src.design.width, canvas.height / src.design.height);
  const x = (canvas.width - src.design.width * k) / 2;
  const y = (canvas.height - src.design.height * k) / 2;
  const fit = Math.abs(k - 1) < 1e-6 && x === 0 && y === 0 ? "" : `html{transform-origin:0 0;transform:translate(${x.toFixed(2)}px,${y.toFixed(2)}px) scale(${k.toFixed(6)})}`;
  // the page box is the design size and positions its children: the export renderer's window is a few pixels
  // taller than the canvas (a frame-number strip), so anything placed from the viewport's bottom would sit lower
  // there than in the preview
  const root = `html,body{margin:0;padding:0;width:${src.design.width}px;height:${src.design.height}px;overflow:hidden}body{position:relative}`;
  const env = { offset: o.offset ?? 0, duration: seconds, fps: o.fps ?? 30, design: src.design, canvas };
  const runtime = `(function(){
var A=window.AICUT=${jsonSafe(env)};A.now=0;A.data=${jsonSafe(src.data)};
A.place=function(anims,start,finished){for(var i=0;i<anims.length;i++){var a=anims[i],e=a.effect;if(!e)continue;
if(finished&&finished(a))e.updateTiming({delay:-1e7});else e.updateTiming({delay:(e.getTiming().delay||0)+(start-A.offset)*1000});
a.pause();a.currentTime=A.now*1000;}};
${src.dataGlobal ? `window[${JSON.stringify(src.dataGlobal)}]=A.data;` : ""}
})();`;
  const wrap = `(function(){var A=window.AICUT,inner=window.render;
if(typeof inner!=="function"){document.documentElement.setAttribute("data-aicut-error","no window.render");return;}
window.render=function(t){A.now=t;return inner(t+A.offset);};})();`;
  const scripts = [runtime, ...src.scripts.map((s) => `/* ${s.name.replace(/\*\//g, "")} */\n${s.code}`), wrap].map((c) => `<script>${scriptSafe(c)}</script>`).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8">${CSP}<title>${(src.title ?? "合成").replace(/[<&]/g, "")}</title>
<style>${src.css}\n${root}${fit}</style></head><body>${src.body}
${scripts}
</body></html>`;
}
