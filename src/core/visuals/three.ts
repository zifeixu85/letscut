/**
 * Three.js (3D / WebGL) in motion graphics. The app serves its own copy of the library at /vendor/three/;
 * a graphic just writes `import * as THREE from "three"` (addons: "three/addons/…") and gets an import map
 * pointing there, in the live preview and in the offscreen renderer alike. CDN addresses of three.js that
 * the AI may write out of habit are turned into the local copy, so nothing is fetched from the network.
 */

export const THREE_PATH = "/vendor/three";

/** The page uses three.js (bare specifier, addon or a CDN copy). */
export function usesThree(html: string): boolean {
  return /\bfrom\s*["']three(?:\/addons\/[^"']*)?["']|\bimport\s*\(\s*["']three|\bimport\s*["']three["']|\/three(?:@[^/"']+)?\/(?:build\/three\.module|examples\/jsm\/)/.test(html);
}

/** The page draws with WebGL (three.js or its own context): it needs the GPU in the offscreen renderer. */
export function usesWebGL(html: string): boolean {
  return usesThree(html) || /getContext\s*\(\s*["'](?:webgl2?|experimental-webgl)["']/.test(html);
}

const CDN_CORE = /https?:\/\/[^"'\s)]*?\/three(?:@[^/"'\s]+)?\/build\/three\.module(?:\.min)?\.js/g;
const CDN_ADDONS = /https?:\/\/[^"'\s)]*?\/three(?:@[^/"'\s]+)?\/examples\/jsm\//g;

/**
 * The graphic's HTML with three.js from `base` (an absolute URL of /vendor/three on the app's server): CDN
 * imports become bare specifiers, any import map of the page is replaced by ours (placed first in <head>).
 * Pages that do not use three.js come back unchanged.
 */
export function withThree(html: string, base: string): string {
  if (!usesThree(html)) return html;
  const root = base.replace(/\/$/, "");
  const map = `<script type="importmap">${JSON.stringify({ imports: { three: `${root}/build/three.module.js`, "three/addons/": `${root}/examples/jsm/` } })}</script>`;
  const local = html.replace(CDN_CORE, "three").replace(CDN_ADDONS, "three/addons/").replace(/<script\b[^>]*type\s*=\s*["']importmap["'][^>]*>[\s\S]*?<\/script>/gi, "");
  if (/<head[^>]*>/i.test(local)) return local.replace(/<head[^>]*>/i, (m) => `${m}${map}`);
  if (/<html[^>]*>/i.test(local)) return local.replace(/<html[^>]*>/i, (m) => `${m}<head>${map}</head>`);
  return `${map}${local}`;
}
