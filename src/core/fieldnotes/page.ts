import { LIVE_ANIMATIONS } from "./scenes.ts";

/**
 * Page shell of a 「现场手记」 graphic: the 1920×1080 stage of the 16:9 engine, scaled to fit any canvas, with
 * a transparent background. Each frame is a pure function of the time t (seconds into the clip): the export
 * renderer and the editor preview pause every CSS animation at t and call window.render(t), which moves the
 * counters, orbits and the slow camera push of the engine.
 */

export const STAGE = { width: 1920, height: 1080 } as const;

/** Design tokens and the shared look of the scenes (styles.css of the engine, without its HUD). */
export const TOKENS = `
:root {
  --paper: #F2EEE5; --paper2: #ECE6DA; --card: #FBF9F4; --ink: #17181B; --ink2: #4A463F; --mute: #8A857C;
  --sig: #FF5A1F; --sig2: #FFB089; --blue: #2B4C7E; --ok: #2F7D4F; --warn: #C8372D;
  --night: #131519; --night2: #1D2026; --nline: rgba(255, 255, 255, .08);
  --ease: cubic-bezier(.2, .8, .2, 1); --back: cubic-bezier(.34, 1.56, .64, 1);
  --sans: "PingFang SC", "Hiragino Sans GB", sans-serif; --serif: "Songti SC", serif; --mono: Menlo, monospace;
}
* { box-sizing: border-box; }`;

const SCENE_CSS = `
.scene { position: absolute; inset: 0; }
.inner { position: absolute; left: 140px; right: 140px; top: 128px; height: 712px; transform-origin: 50% 45%; }
.dark { color: #F4F1EA; }
.dark .sub, .dark .muted { color: rgba(244, 241, 234, .66); }
.tag { display: inline-flex; align-items: center; gap: 14px; font: 600 26px var(--mono); letter-spacing: .1em; color: var(--sig); margin-bottom: 28px; }
.tag::before { content: ""; width: 16px; height: 16px; background: var(--sig); }
.h { font-weight: 700; line-height: 1.16; letter-spacing: .005em; text-wrap: balance; }
.inner div { text-wrap: pretty; }
.sub { font-size: 40px; line-height: 1.5; color: var(--ink2); text-wrap: balance; }
.ttl { font-weight: 700; font-size: 54px; line-height: 1.25; }
mark { color: inherit; padding: 0 .05em; background: linear-gradient(transparent 62%, rgba(255, 90, 31, .92) 62%, rgba(255, 90, 31, .92) 90%, transparent 90%) no-repeat; background-size: 0 100%; animation: mk .6s ease-out var(--md, 1s) both; }
.dark mark { background-image: linear-gradient(transparent 62%, rgba(255, 90, 31, .85) 62%, rgba(255, 90, 31, .85) 90%, transparent 90%); }
.card { background: var(--card); border: 3px solid var(--ink); border-radius: 22px; box-shadow: 0 18px 40px rgba(60, 45, 25, .10); }
.dark .card { background: var(--night2); border-color: rgba(255, 255, 255, .14); box-shadow: none; }
.pill { display: inline-block; padding: 10px 22px; border-radius: 999px; border: 2px solid currentColor; font: 600 24px var(--mono); }
svg.ico { overflow: visible; }
svg.ico path, svg.ico circle, svg.ico rect, svg.ico line, svg.ico polyline { fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.badge { width: 300px; height: 300px; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: var(--card); border: 3px solid var(--ink); box-shadow: 0 24px 50px rgba(60, 45, 25, .12); position: relative; }
.badge::after { content: ""; position: absolute; inset: -22px; border-radius: 50%; border: 2px dashed rgba(23, 24, 27, .2); animation: spin 40s linear infinite; }
.badge svg { width: 150px; height: 150px; color: var(--ink); }
.badge.hot { background: var(--sig); border-color: var(--sig); }
.badge.hot svg { color: #fff; }
.e { animation: rise .7s var(--ease) var(--d, 0s) both; }
.l { animation: fromL .65s var(--ease) var(--d, 0s) both; }
.r { animation: fromR .65s var(--ease) var(--d, 0s) both; }
.p { animation: pop .6s var(--back) var(--d, 0s) both; }
.w { animation: wipe .8s var(--ease) var(--d, 0s) both; }
.f { animation: fade .7s ease-out var(--d, 0s) both; }
.z { animation: zoomin .9s var(--ease) var(--d, 0s) both; }
.dr { stroke-dasharray: 1; stroke-dashoffset: 1; animation: draw .9s ease-out var(--d, .2s) forwards; }
.st { animation: stamp .55s var(--ease) var(--d, .3s) both; }
.flip { animation: flip .7s var(--ease) var(--d, 0s) both; transform-origin: 50% 0; }
@keyframes rise { from { opacity: 0; transform: translateY(40px); } }
@keyframes fromL { from { opacity: 0; transform: translateX(-60px); } }
@keyframes fromR { from { opacity: 0; transform: translateX(60px); } }
@keyframes pop { from { opacity: 0; transform: scale(.82); } }
@keyframes wipe { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
@keyframes fade { from { opacity: 0; } }
@keyframes zoomin { from { opacity: 0; transform: scale(1.12); filter: blur(8px); } }
@keyframes mk { to { background-size: 100% 100%; } }
@keyframes draw { to { stroke-dashoffset: 0; } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes stamp { 0% { opacity: 0; transform: rotate(var(--r, -7deg)) scale(1.8); } 60% { opacity: 1; transform: rotate(var(--r, -7deg)) scale(.95); } 100% { opacity: 1; transform: rotate(var(--r, -7deg)) scale(1); } }
@keyframes flip { from { opacity: 0; transform: perspective(900px) rotateX(-70deg); } }
@keyframes float { 0%, 100% { transform: translateY(0) rotate(var(--rot, 0deg)); } 50% { transform: translateY(-16px) rotate(var(--rot, 0deg)); } }
@keyframes pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.08); } }
@keyframes ring { from { transform: scale(.8); opacity: .7; } to { transform: scale(1.8); opacity: 0; } }
@keyframes flowdot { from { left: 0%; opacity: 0; } 12% { opacity: 1; } 88% { opacity: 1; } to { left: 100%; opacity: 0; } }
@keyframes spoke { from { transform: translateX(0); opacity: 0; } 15% { opacity: 1; } 85% { opacity: 1; } to { transform: translateX(var(--len)); opacity: 0; } }
@keyframes grow { from { transform: scaleX(0); } }
@keyframes blink { 0%, 100% { opacity: .25; } 50% { opacity: 1; } }
@keyframes glowon { from { box-shadow: 0 0 0 0 rgba(255, 90, 31, 0); } to { box-shadow: 0 0 0 6px rgba(255, 90, 31, .9), 0 20px 50px rgba(255, 90, 31, .25); } }
@keyframes dim { to { opacity: .28; filter: saturate(.3); } }
@keyframes lift { to { transform: translateY(-14px) scale(1.03); } }`;

const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">`;

/** Scale and offset that fit the 1920×1080 stage into a canvas (letterboxed in other shapes). */
export function stageFit(size: { width: number; height: number }): { k: number; x: number; y: number } {
  const k = Math.min(size.width / STAGE.width, size.height / STAGE.height);
  return { k, x: (size.width - STAGE.width * k) / 2, y: (size.height - STAGE.height * k) / 2 };
}

/** The engine writes `--d` and the element's own style as two attributes; a browser would keep only the first. */
export const mergeStyles = (h: string) => {
  const once = (s: string) => s.replace(/style="([^"]*)"\s+style="([^"]*)"/g, (_m, a: string, b: string) => `style="${a};${b}"`);
  return once(once(h));
};

export interface ShellInput {
  size: { width: number; height: number };
  /** extra CSS after the shared look */
  css?: string;
  /** stage HTML */
  body: string;
  /** script after the stage (defines window.render) */
  script?: string;
  /** stage text colour (dark scenes set their own) */
  color?: string;
}

/** CSS without the whitespace (pages are stored in the project, once per graphic). */
export const minifyCss = (css: string) => css.replace(/\s+/g, " ").replace(/\s*([{};,])\s*/g, "$1").replace(/;}/g, "}").trim();

export function shell(o: ShellInput): string {
  const f = stageFit(o.size);
  return `<!doctype html><html><head><meta charset="utf-8">${CSP}
<style>${minifyCss(`${TOKENS}
html, body { margin: 0; padding: 0; width: ${o.size.width}px; height: ${o.size.height}px; overflow: hidden; background: transparent; }
body { font-family: var(--sans); color: ${o.color ?? "var(--ink)"}; -webkit-font-smoothing: antialiased; }
#stage { position: absolute; left: ${f.x.toFixed(1)}px; top: ${f.y.toFixed(1)}px; width: ${STAGE.width}px; height: ${STAGE.height}px; transform: scale(${f.k.toFixed(5)}); transform-origin: 0 0; overflow: hidden; }
${o.css ?? ""}`)}</style></head><body><div id="stage">${o.body}</div>${o.script ? `<script>${o.script}</script>` : ""}</body></html>`;
}

export interface SceneRuntime {
  /** seconds of the clip */
  dur: number;
  hold: boolean;
  phase: number;
  /** seconds from the camera sequence start to this clip, and the sequence length */
  at: number;
  of: number;
}

/**
 * Per-frame logic of a scene, run by window.render(t): a continued shot shows its entrance finished and keeps
 * looping motion going (by shifting animation delays once), numbers count up, dots orbit, and the camera
 * pushes in slowly over the whole sequence and lifts away in its last 0.38 s.
 */
export function sceneScript(r: SceneRuntime): string {
  return `(function(){
var C=${JSON.stringify({ ...r, live: LIVE_ANIMATIONS })};
var LIVE={};C.live.forEach(function(n){LIVE[n]=1;});
var inner=document.querySelector('.inner');
var counters=[].slice.call(document.querySelectorAll('[data-count]'));
var orbits=[].slice.call(document.querySelectorAll('[data-orbit]'));
var tuned=false;
function tune(){if(tuned)return;tuned=true;document.getAnimations().forEach(function(a){var n=a.animationName,e=a.effect;if(!n||!e)return;var dl=e.getTiming().delay||0;if(LIVE[n]){if(C.phase)e.updateTiming({delay:dl-C.phase*1000});}else if(C.hold)e.updateTiming({delay:-1e7});});}
function clamp(x){return Math.max(0,Math.min(1,x));}
function ease(p){return 1-Math.pow(1-p,3);}
window.render=function(t){
  tune();
  for(var i=0;i<counters.length;i++){var c=counters[i];var p=C.hold?1:clamp((t-(+c.dataset.delay||0))/(+c.dataset.dur||1.5));c.textContent=Math.round(+c.dataset.count*ease(p)).toLocaleString('en-US')+(c.dataset.suffix||'');}
  var lt=t+C.phase;
  for(var j=0;j<orbits.length;j++){var o=orbits[j].dataset.orbit.split(',').map(Number);var ang=-Math.PI/2+(lt/o[3])*Math.PI*2;orbits[j].style.transform='translate('+(o[0]+o[2]*Math.cos(ang)).toFixed(1)+'px,'+(o[1]+o[2]*Math.sin(ang)).toFixed(1)+'px)';}
  if(inner){var seq=C.of>0?C.of:C.dur;var pos=C.at+t;var p2=clamp(pos/Math.max(1,seq));var tail=seq-pos;var k=tail<0.38?Math.min(1,(0.38-tail)/0.38):0;
    inner.style.transform='translateY('+(-18*k).toFixed(1)+'px) scale('+(1+0.022*p2).toFixed(4)+')';inner.style.opacity=(1-k).toFixed(3);}
};
window.render(0);
})();`;
}

export { SCENE_CSS };
