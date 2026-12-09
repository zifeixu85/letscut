import { describe, expect, it } from "vitest";
import { codeFiles, reportFixed, source } from "./arch-lib.ts";

/**
 * 请求和 AI 工具给的路径（导入、参考视频、要读的文件夹）一律经 src/server/base/request-path.ts 查一遍再碰磁盘：
 * Windows 上网络共享（\\host\share、//host/share）会被连上、交出用户的 Windows 登录（NTLM）。新的入口用
 * `requestPath(z.string()…)` 写这个字段；现有的写法在基线里，只许减少。
 */

/** a route or an AI tool is declared here */
const ENTRY = /\bregisterTool\s*\(|\bdef\s*\(\s*\{|\b(?:app|a)\s*\.\s*(?:get|post|put|patch|delete)\s*\(/;
/** a schema field a path goes in, written as a plain string or list of strings */
const PLAIN_PATH_FIELD = /\b(?:path|paths|folder|folders|file|files|dir|source)\s*:\s*z\s*\.\s*(?:string\s*\(|array\s*\(\s*z\s*\.\s*string\s*\()/g;

/** server-side route and tool files: file → how many path fields skip the check */
export function plainRequestPaths(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of codeFiles()) {
    if (f.startsWith("src/web/") || f.startsWith("src/core/") || /^(src|private)\/workbenches\/[^/]+\/web\//.test(f)) continue;
    const { code } = source(f);
    if (!ENTRY.test(code)) continue;
    const n = [...code.matchAll(PLAIN_PATH_FIELD)].length;
    if (n) out[f] = n;
  }
  return out;
}

/**
 * 2026-11-23 记的，都查过：要么不是本机路径，要么在用它的地方已经按同样的规则查过。
 * - checkup/ledger.ts：`source` 是用户原话，不是路径。
 * - skills/index.ts：`source` 是 GitHub 网址或文件夹，文件夹在 skills/library.ts inspectSource 里用 localAbsolutePath 查。
 * - skills/tools.ts：`file` 是 Skill 文件夹里的相对路径；`path` 在 skills/overlay.ts importOverlay 里查。
 * - index.ts：对话附件 `path` 在 chat-files.ts linkFile 里查。
 * - exports.ts：/api/reveal 的 `path` 在路由里用 onThisComputer 查（不是本机就答「不在了」）；/api/jianying/delete 的
 *   `folder` 只认剪映草稿目录里的（jianying/draft.ts inside）。
 * - clips/server.ts：显示在文件夹里的 `path` 只认这次切片自己记下的结果。
 */
const BASELINE: Record<string, number> = {
  "private/workbenches/clips/server.ts": 1,
  "src/server/checkup/ledger.ts": 1,
  "src/server/exports.ts": 2,
  "src/server/index.ts": 1,
  "src/server/skills/index.ts": 1,
  "src/server/skills/tools.ts": 2,
};

describe("请求给的路径走 requestPath()", () => {
  it("路由和工具里直接用 z.string() 收路径的字段：不比基线多", () => {
    const now = plainRequestPaths();
    reportFixed("没走 requestPath 的路径字段", Object.keys(BASELINE).filter((f) => (now[f] ?? 0) < BASELINE[f]!).map((f) => `${f}: ${now[f] ?? 0} < ${BASELINE[f]}`));
    const over = Object.entries(now).filter(([f, n]) => n > (BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n}`);
    expect(over, "用 src/server/base/request-path.ts 的 requestPath(z.string()…)（工作台从 module-api 拿）").toEqual([]);
  });

  it("认得出：path、paths、folder、file 这些名字，字符串或字符串列表；不管已经走 requestPath 的", () => {
    const hits = (s: string) => [...s.matchAll(PLAIN_PATH_FIELD)].length;
    expect(hits("z.object({ path: z.string().min(1) })")).toBe(1);
    expect(hits("{ paths: z.array(z.string()).min(1) }")).toBe(1);
    expect(hits("{ folder : z . string() }")).toBe(1);
    expect(hits("{ path: requestPath(z.string().min(2)) }")).toBe(0);
    expect(hits("{ paths: z.array(requestPath(z.string())) }")).toBe(0);
    expect(hits("{ assetId: z.string(), name: z.string() }")).toBe(0);
    expect(hits("{ source: z.enum(SOURCES) }")).toBe(0);
  });
});
