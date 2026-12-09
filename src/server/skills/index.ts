import type { Hono } from "hono";
import { z } from "zod";
import type { Services } from "../services.ts";
import { fromWindow, WINDOW_HEADER, windowOnly } from "../window-gate.ts";
import { blenderStatus } from "./blender/index.ts";
import { installStaged, listSkills, removeSkill, skillText, sweepStaging, updateSkill } from "./library.ts";
import { dropStaged, getStaged, stage, takeStaged } from "./staging.ts";
import { answerDesktopConfirm, confirmNative, nextDesktopConfirm } from "./confirm.ts";
import "./tools.ts";
import "./blender/tool.ts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { requestLang, wordsOf, type Params } from "../base/words.ts";

/**
 * Skills & plugins: the settings page's endpoints, the AI tools (imported above) and the line the built-in chat adds
 * each turn. Mount with one call in src/server/index.ts: registerSkillRoutes(app, services); the chat connects with
 * connectSkillHub (src/server/agent.ts) so a turn's reply shows the Skills it used and the Skill cards.
 *
 * These are page requests (the local-origin guard and the x-aicut-client header keep other sites out), not tools: the
 * AI cannot install or switch on a Skill through its MCP door. In 开放 the AI's shell could still call these routes
 * itself, so switching one on or allowing its scripts must come from the app window (window-gate.ts
 * 「只在窗口里确认」) or be confirmed in a native dialog (confirm.ts) — e.g. the editor opened inside Codex. On macOS the
 * server shows it; on Windows and Linux the desktop app's main process does, through the two confirm routes below.
 */

/** A click in the app window counts as the user's; anywhere else the user confirms in a native dialog. */
const confirmed = (header: string | undefined, message: string, button: string): Promise<boolean> =>
  fromWindow(header) ? Promise.resolve(true) : confirmNative(message, button);

const GRANT = "你在消息里 @ 它时，AI 会照这个 Skill 的说明做（改片仍只能通过剪辑台的工具，花钱仍要你确认）。";
const AUTO = "AI 觉得合适时会自己用它，不用你 @ 点名（对话里会写明这一轮用了哪个 Skill）。";

/** a refusal in the asking page's language, with its key (docs/requests/app-error.md) */
function refuse(c: Context, key: string, status: ContentfulStatusCode, params?: Params): Response {
  return c.json({ error: wordsOf(requestLang(c.req.header("x-aicut-lang")), key, params), code: key, ...(params ? { params } : {}) }, status);
}

export function registerSkillRoutes(app: Hono, _services: Services): void {
  void sweepStaging().catch(() => {});
  app.get("/api/skills", async (c) => c.json({ skills: await listSkills(), blender: await blenderStatus() }));

  /** fetch a GitHub folder or a local folder into staging and review every Skill in it (nothing is installed yet) */
  app.post("/api/skills/inspect", async (c) => {
    const body = z.object({ source: z.string().trim().min(1).max(2000) }).parse(await c.req.json());
    return c.json(await stage(body.source));
  });

  /** a chat install card (propose_skill_install) loads what the review found */
  app.get("/api/skills/staged/:id", (c) => {
    const s = getStaged(c.req.param("id"));
    return s ? c.json(s) : refuse(c, "skills.server.checkExpired", 410);
  });

  /** the user's click on the review card: install the chosen Skills, on or off */
  app.post("/api/skills/install", async (c) => {
    const body = z.object({ stagingId: z.string(), dirs: z.array(z.string().max(400)).min(1).max(50), enable: z.boolean().default(false) }).parse(await c.req.json());
    const s = getStaged(body.stagingId);
    if (!s) return refuse(c, "skills.server.checkExpiredAdd", 410);
    if (body.enable) {
      const names = s.candidates.filter((x) => body.dirs.includes(x.dir)).map((x) => x.name).join("、");
      if (!(await confirmed(c.req.header(WINDOW_HEADER), `启用 Skill：${names}？\n${GRANT}`, "启用"))) return refuse(c, "skills.server.notConfirmedInstall", 403);
    }
    takeStaged(body.stagingId);
    return c.json({ installed: await installStaged(s, body.dirs, body.enable) });
  });

  app.post("/api/skills/discard", async (c) => {
    const body = z.object({ stagingId: z.string() }).parse(await c.req.json());
    await dropStaged(body.stagingId);
    return c.json({ ok: true });
  });

  app.patch("/api/skills/:id", async (c) => {
    const body = z.object({ enabled: z.boolean().optional(), scripts: z.boolean().optional(), mode: z.enum(["named", "auto"]).optional() }).parse(await c.req.json());
    const s = (await listSkills()).find((x) => x.id === c.req.param("id"));
    if (!s) return refuse(c, "skills.server.noSkill", 404);
    const header = c.req.header(WINDOW_HEADER);
    if (body.enabled && !s.enabled && !(await confirmed(header, `启用 Skill「${s.name}」？\n${GRANT}`, "启用"))) return refuse(c, "skills.server.notConfirmed", 403, { button: "启用" });
    if (body.mode === "auto" && s.mode !== "auto" && !(await confirmed(header, `让 AI 自己决定什么时候用 Skill「${s.name}」？\n${AUTO}`, "自动用"))) return refuse(c, "skills.server.notConfirmed", 403, { button: "自动用" });
    if (body.scripts && !s.scripts && !(await confirmed(header, `允许 AI 运行 Skill「${s.name}」带的 ${s.review.scripts.length} 个脚本？\n脚本在 AI 自己的工作文件夹里运行，可以联网（开放权限时）。只给你信得过的 Skill 打开。`, "允许"))) return refuse(c, "skills.server.notConfirmed", 403, { button: "允许" });
    return c.json(await updateSkill(s.id, body));
  });

  app.delete("/api/skills/:id", async (c) => { await removeSkill(c.req.param("id")); return c.json({ ok: true }); });

  /**
   * The desktop app's side of confirm.ts on Windows and Linux: its main process long-polls the next question, shows it
   * in a native dialog and answers here. Only the window secret opens these, which the AI's shell does not have.
   */
  app.get("/api/skills/confirm/next", async (c) => windowOnly(c) ?? c.json({ request: await nextDesktopConfirm() }));
  app.post("/api/skills/confirm/:id", async (c) => {
    const refused = windowOnly(c);
    if (refused) return refused;
    const body = z.object({ confirmed: z.boolean() }).parse(await c.req.json());
    // read by the desktop app only (a question answered late or twice), never shown to anyone
    return answerDesktopConfirm(c.req.param("id"), body.confirmed) ? c.json({ ok: true }) : c.json({ ok: false }, 404);
  });

  /** SKILL.md as installed, for 「查看原文」 (also works while the Skill is off) */
  app.get("/api/skills/:id/text", async (c) => c.json({ text: await skillText(c.req.param("id")) }));
}

export { skillsBrief } from "./brief.ts";
export { connectSkillHub } from "./turns.ts";
