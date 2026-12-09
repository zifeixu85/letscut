import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..");
/** the server and the workbench modules register on the one Hono app (`app`, or `a` in src/server/index.ts) */
const SCAN = ["src/server", "src/workbenches"];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? files(f) : f.endsWith(".ts") && !f.endsWith(".d.ts") ? [f] : [];
  });
}

export interface Route { key: string; line: number }
/**
 * Every `app.post(path, …)` / `a.get(path, …)` in one file. A plain "…" path is the same route wherever it is written;
 * a `${prefix}/…` template or a constant depends on that file's prefix, so it only counts as the same within the file.
 */
export function routes(src: string, file = ""): Route[] {
  const re = /\b(?:app|a)\.(get|post|put|patch|delete|all)\(\s*("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|[A-Za-z_$][\w$]*)\s*,/g;
  return [...src.matchAll(re)].map((m) => {
    const raw = m[2]!;
    const path = raw.startsWith('"') ? raw.slice(1, -1) : `${file}::${raw}`;
    return { key: `${m[1]!.toUpperCase()} ${path}`, line: src.slice(0, m.index).split("\n").length };
  });
}

describe("服务端路由", () => {
  it("同一个方法加路径只注册一次（先注册的先命中，后面那个永远到不了）", () => {
    const seen = new Map<string, string>();
    const dup: string[] = [];
    let total = 0;
    for (const f of SCAN.flatMap((d) => files(join(ROOT, d)))) {
      const rel = relative(ROOT, f);
      for (const r of routes(readFileSync(f, "utf8"), rel)) {
        total++;
        const at = `${rel}:${r.line}`;
        const first = seen.get(r.key);
        if (first) dup.push(`${r.key}：${first} 和 ${at}`);
        else seen.set(r.key, at);
      }
    }
    expect(total).toBeGreaterThan(150);
    expect(dup).toEqual([]);
  });

  it("认得出撞了的两条；模板和常量写的路径只在同一个文件里算重", () => {
    const src = 'app.post("/api/projects/:id/restore", a);\napp.post("/api/projects/:id/restore", b);\napp.get(`${base}/x`, c);\na.get(S, d);';
    expect(routes(src, "f.ts").map((r) => r.key)).toEqual([
      "POST /api/projects/:id/restore", "POST /api/projects/:id/restore", "GET f.ts::`${base}/x`", "GET f.ts::S",
    ]);
  });
});
