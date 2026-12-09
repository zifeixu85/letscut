import { z } from "zod";
import { shell } from "./page.ts";

/**
 * The engine's global layers, cut into clips the editor can hold. They are generated from the project by
 * syncOps (never edited by hand) and split by what they depend on, so an edit re-renders as little as possible:
 *
 * - 背景·声纹 (`fn-bg`, under the scenes, 30 fps): paper/night background with drifting colour blobs and a
 *   moving grid, plus the voiceprint orb. It follows the content like footage: its clock and voice levels
 *   travel with the clip, so cutting a sentence only touches the clips at the cut.
 * - 章节·进度 (`fn-hud`, above the scenes, 2 fps): brand, chapter label, rule and the chapter progress bar.
 *   It depends on the whole timeline (chapter lengths, total), so any length change re-renders it — which is
 *   why it is drawn at 2 frames per second (the fill moves about 1 px per second).
 */

export const BG_FPS = 30;
export const HUD_FPS = 2;
/** frames of voice level kept before a background clip (the orb's ring shows the last 54 frames) */
export const LEVEL_HISTORY = 56;
/** the background eases between paper and night over this long when a scene of the other kind starts */
export const DARK_EASE = 0.55;
/** text and lines switch colour when the background is half dark: this long after the scene starts */
export const DARK_SWITCH = DARK_EASE * (1 - Math.cbrt(0.5));

export const BgParams = z.object({
  /** background clock at the start of the clip (seconds): where the blobs and grid have drifted to */
  clock: z.number().min(0).max(36_000),
  /** darkness (0 paper, 1 night) eases from → to at the start of the clip */
  from: z.number().min(0).max(1),
  to: z.number().min(0).max(1),
  /** voice level 0–100 per frame, starting LEVEL_HISTORY frames before the clip */
  level: z.array(z.number().int().min(0).max(100)).max(30 * 60 * 10).default([]),
  /** voiceprint orb: speaker name and the small line under it; null hides it */
  orb: z.object({ name: z.string().max(12), note: z.string().max(24).default("") }).nullable().default(null),
});
export type BgParams = z.infer<typeof BgParams>;

export const HudSeg = z.object({ no: z.string().max(4), start: z.number().min(0), end: z.number().min(0) });
export const HudParams = z.object({
  /** timeline time at the start of the clip (seconds) */
  t0: z.number().min(0),
  /** video length (seconds) */
  total: z.number().positive(),
  /** chapter segments of the progress bar, the opening first ("00") */
  segs: z.array(HudSeg).min(1).max(61),
  /** chapter label at the top right, e.g. "01 · FDE 是什么" */
  label: z.string().max(40),
  dark: z.boolean(),
  brand: z.string().max(40).default(""),
});
export type HudParams = z.infer<typeof HudParams>;

/**
 * The engine's paper grain (a fractal-noise tile at half opacity, multiplied onto the background) never changes,
 * so it is one still image above the background instead of noise in every background frame (noisy frames
 * render at less than half the speed). Multiplying by 1 − a·(1 − c) equals laying black over it at alpha
 * a·(1 − c): with the engine's colour (0.5, 0.45, 0.4) and a = 0.5 × 0.07 × noise that is 0.01925 × noise
 * (the slight warm tint of the multiply is dropped).
 */
const GRAIN_TILE = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.01925 0'/></filter><rect width='160' height='160' filter='url(%23n)'/></svg>")`;

/** The grain as a page (rendered once to a transparent PNG per canvas size). */
export function grainHtml(size: { width: number; height: number }): string {
  return shell({ size, css: `#grain { position: absolute; inset: 0; background-image: ${GRAIN_TILE}; }`, body: '<div id="grain"></div>' });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Background and voiceprint for one clip (the engine's drawBg and drawOrb); the grain is its own layer. */
export function bgHtml(p: BgParams, size: { width: number; height: number }): string {
  const cfg = { clock: p.clock, from: p.from, to: p.to, level: p.level, fps: BG_FPS, hist: LEVEL_HISTORY, ease: DARK_EASE, orb: Boolean(p.orb) };
  /** the orb shows the speaker's first two characters, as a single-quoted script string */
  const glyph = `'${[...(p.orb?.name ?? "")].slice(0, 2).join("").replace(/[\\'<]/g, (c) => (c === "<" ? "\\u003c" : `\\${c}`))}'`;
  const css = `
#bg { position: absolute; inset: 0; }
#orb { position: absolute; left: 140px; bottom: 74px; width: 330px; height: 92px; display: flex; align-items: center; gap: 16px; }
#orb canvas { width: 92px; height: 92px; }
#orb .who { font: 700 26px var(--sans); line-height: 1.2; }
#orb .who small { display: block; font: 500 17px var(--mono); color: var(--mute); letter-spacing: .06em; margin-top: 4px; }`;
  const body = `<canvas id="bg" width="1920" height="1080"></canvas>${p.orb ? `<div id="orb"><canvas id="orbc" width="184" height="184"></canvas><div class="who">${esc(p.orb.name)}<small>${esc(p.orb.note)}</small></div></div>` : ""}`;
  const script = `(function(){
var C=${JSON.stringify(cfg)};
var g=document.getElementById('bg').getContext('2d');
var oc=document.getElementById('orbc');var orb=oc&&oc.getContext('2d');var who=document.querySelector('#orb .who');
function clamp(x){return Math.max(0,Math.min(1,x));}
function ease(p){return 1-Math.pow(1-p,3);}
function mix(a,b,k){return a.map(function(x,j){return Math.round(x+(b[j]-x)*k);});}
var PAPER=[242,238,229],NIGHT=[19,21,25];
var BLOBS=[[0.18,0.3,520,[255,90,31],0.10],[0.82,0.72,600,[43,76,126],0.09],[0.6,0.15,420,[255,176,137],0.08]];
function lv(f){var v=C.level[f];return v==null?0:v;}
function drawBg(t,dk){
  var c=mix(PAPER,NIGHT,dk);g.fillStyle='rgb('+c[0]+','+c[1]+','+c[2]+')';g.fillRect(0,0,1920,1080);
  BLOBS.forEach(function(b,j){var cx=1920*b[0]+Math.sin(t*0.07+j*2)*120,cy=1080*b[1]+Math.cos(t*0.05+j)*80;var grd=g.createRadialGradient(cx,cy,0,cx,cy,b[2]);
    grd.addColorStop(0,'rgba('+b[3].join(',')+','+(b[4]*(1+dk*0.6))+')');grd.addColorStop(1,'rgba('+b[3].join(',')+',0)');g.fillStyle=grd;g.fillRect(0,0,1920,1080);});
  var off=(t*6)%60;
  if(dk<1){g.strokeStyle='rgba(23,24,27,'+(0.05*(1-dk))+')';g.lineWidth=1;g.beginPath();for(var x=-60+off;x<1920;x+=60){g.moveTo(x,0);g.lineTo(x,1080);}for(var y=0;y<1080;y+=60){g.moveTo(0,y);g.lineTo(1920,y);}g.stroke();}
  if(dk>0){g.fillStyle='rgba(255,255,255,'+(0.08*dk)+')';for(var x2=off;x2<1920;x2+=60)for(var y2=30;y2<1080;y2+=60)g.fillRect(x2,y2,2,2);}
}
function drawOrb(f,dk){
  var L=0;for(var k=-2;k<=2;k++)L+=lv(f+k)/5;L/=100;
  orb.clearRect(0,0,184,184);
  for(var r=0;r<3;r++){orb.beginPath();orb.arc(92,92,54+L*(24+r*16),0,Math.PI*2);orb.strokeStyle='rgba(255,90,31,'+((0.45-r*0.13)*(0.4+L))+')';orb.lineWidth=4;orb.stroke();}
  orb.beginPath();orb.arc(92,92,54,0,Math.PI*2);orb.fillStyle='#FF5A1F';orb.fill();
  for(var s=0;s<28;s++){var v=lv(f-s*2)/100;var a=(s/28)*Math.PI*2-Math.PI/2;var r1=60,r2=60+4+v*18;
    orb.beginPath();orb.moveTo(92+r1*Math.cos(a),92+r1*Math.sin(a));orb.lineTo(92+r2*Math.cos(a),92+r2*Math.sin(a));
    orb.strokeStyle=dk>0.5?'rgba(244,241,234,.55)':'rgba(23,24,27,.35)';orb.lineWidth=3;orb.lineCap='round';orb.stroke();}
  orb.fillStyle='#fff';orb.font='800 34px "PingFang SC"';orb.textAlign='center';orb.textBaseline='middle';orb.fillText(${glyph},92,94);
  if(who)who.style.color=dk>0.5?'#F4F1EA':'#17181B';
}
window.render=function(t){
  var dk=C.from+(C.to-C.from)*ease(clamp(t/C.ease));
  drawBg(C.clock+t,dk);
  if(orb)drawOrb(C.hist+Math.round(t*C.fps),dk);
};
window.render(0);
})();`;
  return shell({ size, css, body, script });
}

/** Brand, chapter label, rule and progress bar for one clip (the engine's HUD without captions and orb). */
export function hudHtml(p: HudParams, size: { width: number; height: number }): string {
  const W = 1640, GAP = 10;
  const usable = W - GAP * (p.segs.length - 1);
  let x0 = 0;
  const segs = p.segs.map((s) => {
    const w = (usable * Math.max(0, s.end - s.start)) / p.total;
    const html = `<div class="seg" style="left:${x0.toFixed(1)}px;width:${w.toFixed(1)}px"><b></b><em>${s.no === "00" ? "" : esc(s.no)}</em></div>`;
    x0 += w + GAP;
    return html;
  }).join("");
  const ink = p.dark ? "#F4F1EA" : "#17181B";
  const track = p.dark ? "rgba(255,255,255,.16)" : "rgba(120,112,100,.22)";
  const css = `
#brand { position: absolute; left: 140px; top: 50px; font: 500 22px var(--mono); letter-spacing: .08em; color: var(--mute); display: flex; align-items: center; gap: 14px; }
#brand i { width: 12px; height: 12px; background: var(--sig); display: inline-block; }
#chap { position: absolute; right: 140px; top: 50px; font: 600 22px var(--mono); letter-spacing: .06em; color: var(--sig); }
#rule { position: absolute; left: 140px; right: 140px; top: 92px; height: 2px; background: ${ink}; opacity: .14; }
#prog { position: absolute; left: 140px; right: 140px; bottom: 34px; height: 6px; }
#prog .seg { position: absolute; top: 0; height: 6px; border-radius: 3px; background: ${track}; overflow: hidden; }
#prog .seg b { position: absolute; left: 0; top: 0; bottom: 0; background: var(--sig); border-radius: 3px; }
#prog .seg em { position: absolute; top: -26px; left: 0; font: 600 15px var(--mono); font-style: normal; color: var(--mute); opacity: .9; }`;
  const body = `<div id="brand"><i></i>${esc(p.brand)}</div><div id="chap">${esc(p.label)}</div><div id="rule"></div><div id="prog">${segs}</div>`;
  const script = `(function(){
var C=${JSON.stringify({ t0: p.t0, segs: p.segs })};
var fills=[].slice.call(document.querySelectorAll('#prog .seg b'));var labels=[].slice.call(document.querySelectorAll('#prog .seg em'));
function clamp(x){return Math.max(0,Math.min(1,x));}
window.render=function(lt){var t=C.t0+lt;C.segs.forEach(function(s,j){fills[j].style.width=(clamp((t-s.start)/Math.max(1e-6,s.end-s.start))*100).toFixed(2)+'%';labels[j].style.color=t>=s.start&&t<s.end?'#FF5A1F':'';});};
window.render(0);
})();`;
  return shell({ size, css, body, script, color: ink });
}
