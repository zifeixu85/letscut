import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompositionSource } from "../../core/composition/bundle.ts";

/**
 * The FDE 16:9 engine (`<folder>/player/`: player.html, styles.css, icons.js, scenes.js, engine.js and the
 * compiled data.js) as a code composition. Its files are read as text and nothing runs on the server; the page
 * runs only in the sandboxed preview and export renderers, like every motion graphic.
 *
 * Two small changes make the engine keep the editor's time contract (the renderers set every animation's time
 * to the frame's time): a shot's new animations are shifted to start at the shot (`AICUT.place`) instead of
 * being set per frame, and `window.render(t)` calls the engine's own `seek(t)`. Everything else is the engine
 * as written, so the picture is the same as its own renders.
 */

const PATCHES: Array<{ what: string; find: RegExp; put: string }> = [
  {
    what: "镜头挂载时的动画时间",
    find: /(const anims = el\.getAnimations\(\{ subtree: true \}\)\s*\n)\s*anims\.forEach\(\(a\) => a\.pause\(\)\)/,
    put: "$1    window.AICUT.place(anims, b.start, (a) => cont[i] && !LIVE.has(a.animationName))",
  },
  {
    what: "每帧设置动画时间",
    find: /\n\s*for \(const a of cur\.anims\) a\.currentTime = [^\n]+/,
    put: "\n    // animation times: set by the renderer for every frame (shifted per shot by AICUT.place)",
  },
  {
    // the fonts can finish loading after the preview already asked for a frame: draw that frame again, not t = 0
    what: "字体加载后的首帧",
    find: /window\.ready = document\.fonts\.ready\.then\(\(\) => \{ window\.seek\(0\); return true \}\)/,
    put: "window.ready = document.fonts.ready.then(() => { window.render(window.AICUT.now); return true })",
  },
];

/** engine.js with the time contract of the editor. Throws when the engine no longer looks as expected. */
export function adaptEngine(code: string): string {
  let out = code;
  for (const p of PATCHES) {
    if (!p.find.test(out)) throw new Error(`横版引擎 engine.js 和预期不一样，没法接入（找不到：${p.what}）`);
    out = out.replace(p.find, p.put);
  }
  return `${out}\nwindow.render = (t) => { window.seek(t) }\n`;
}

/** The body of player.html without its <script> tags (the bundle adds the scripts itself). */
export function playerBody(html: string): string {
  const m = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  if (!m) throw new Error("player.html 里没有 <body>");
  return m[1]!.replace(/<script\b[\s\S]*?<\/script>/gi, "").trim();
}

/** player/data.js (`window.DATA = {…};`) read as JSON. */
export async function engineData(file: string): Promise<{ total: number; beats: unknown[]; chapters: unknown[]; captions: unknown[]; header?: string; level: number[] }> {
  const text = (await readFile(file, "utf8")).trim().replace(/^window\.DATA\s*=\s*/, "").replace(/;\s*$/, "");
  return JSON.parse(text);
}

export async function engineComposition(folder: string): Promise<{ source: CompositionSource; total: number }> {
  const dir = join(folder, "player");
  const need = ["player.html", "styles.css", "icons.js", "scenes.js", "engine.js", "data.js"];
  for (const f of need) if (!existsSync(join(dir, f))) throw new Error(`横版引擎缺文件：${join(dir, f)}`);
  const sb = join(folder, "storyboard.mjs");
  if (existsSync(sb) && statSync(join(dir, "data.js")).mtimeMs < statSync(sb).mtimeMs) throw new Error("player/data.js 比 storyboard.mjs 旧：分镜改过后先在该目录运行 node build-data.mjs");
  const read = (f: string) => readFile(join(dir, f), "utf8");
  const [html, css, icons, scenes, engine, data] = await Promise.all([read("player.html"), read("styles.css"), read("icons.js"), read("scenes.js"), read("engine.js"), engineData(join(dir, "data.js"))]);
  const source: CompositionSource = {
    design: { width: 1920, height: 1080 },
    opaque: true,
    css,
    body: playerBody(html),
    scripts: [{ name: "icons.js", code: icons }, { name: "scenes.js", code: scenes }, { name: "engine.js", code: adaptEngine(engine) }],
    data,
    dataGlobal: "DATA",
    title: data.header ?? "横版引擎",
  };
  return { source, total: data.total };
}
