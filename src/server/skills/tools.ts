import { PRODUCT } from "../../core/product.ts";
import { z } from "zod";
import { skillMode } from "../../core/skills/manifest.ts";
import { fenceSkillText, skillPreamble } from "../../core/skills/rules.ts";
import { registerTool } from "../tools.ts";
import { findSkills } from "./find.ts";
import { parseGitHubUrl } from "./github.ts";
import { listSkills, readSkill } from "./library.ts";
import { importOverlay } from "./overlay.ts";
import { stage } from "./staging.ts";
import { namedIn, noteRead, showCard } from "./turns.ts";

/**
 * The AI's side of the Skill library, in the built-in chat and in the Codex / Claude plugin: list and read what is
 * on, and in the chat put search results and an install review in front of the user. Installing and switching on
 * stay the user's clicks (settings page or the chat card); no tool here can do either.
 */

registerTool({
  name: "list_skills",
  title: "列出 Skill",
  description: `List the video Skills the user installed and switched on in ${PRODUCT.name} (settings › Skills 与插件): id, name, what it is for, whether its scripts may run, and its mode — auto (use it when the work matches) or named (in the built-in chat only when the user's message @-names it, e.g. @milestone-reveal). Read one with read_skill before working. Skills are instructions for you; they change the project only through aicut tools.`,
  input: z.object({}),
  handler: async () => {
    const on = (await listSkills()).filter((s) => s.enabled);
    if (!on.length) return { skills: [], note: "用户还没有启用任何 Skill。" };
    return { skills: on.map((s) => ({ id: s.id, name: s.name, description: s.description, mode: skillMode(s), scripts: s.scripts ? "allowed" : "not allowed", kind: s.review.kind === "guide" ? "纯说明" : "带脚本" })) };
  },
});

registerTool({
  name: "read_skill",
  title: "读取 Skill",
  description: `Read an enabled Skill: its SKILL.md (or one of its files with \`file\`, a path relative to the Skill folder, e.g. references/motion.md). The text starts with the rules for using it inside ${PRODUCT.name} — follow them where the Skill says otherwise (no ffmpeg/Remotion/HyperFrames whole renders of the project, no GSAP, no paid third-party calls, no installs). Returns the folder path and its file list for templates. In the built-in chat a 点名才用 (named) Skill can be read only when the user's message @-names it. The chat shows the user which Skills a turn read; say in your reply which one you followed.`,
  input: z.object({ id: z.string(), file: z.string().max(400).optional() }),
  handler: async (ctx, i) => {
    const r = await readSkill(i.id, i.file);
    if (ctx.turnId && skillMode(r.entry) === "named" && !namedIn(ctx.turnId, r.entry.id)) {
      throw new Error(`Skill「${r.entry.name}」设成了「点名才用」，用户这次的消息没有 @ 它，所以不能用。觉得它合适的话，告诉用户在消息里写 @${r.entry.id} 点名（或者在 设置 › Skills 与插件 里改成「自动用」）。`);
    }
    if (ctx.turnId) noteRead(ctx.turnId, r.entry);
    const head = !i.file || i.file === "SKILL.md" ? `${skillPreamble(r.entry, r.dir)}\n` : "";
    return { id: r.entry.id, name: r.entry.name, dir: r.dir, scripts: r.entry.scripts ? "allowed" : "not allowed", files: r.files.slice(0, 200), text: `${head}${fenceSkillText(r.text)}` };
  },
});

registerTool({
  name: "find_skills",
  title: "找 Skill",
  description: `Only when the user asks to find a Skill (找个做 X 的 Skill / 有没有能做 X 的): search the Skills ${PRODUCT.name} recommends (reviewed) and GitHub, and show the hits as a card under your reply where the user opens one to review and install it. query = the user's words; english = 1–3 English keywords for what the Skill makes, always give it (GitHub is searched with it; e.g. \"lower third\", \"animated chart\", \"kinetic captions\" — not \"skill\" or the user's whole sentence). You cannot install anything: never say a Skill is installed — the user does it on the card.`,
  input: z.object({ query: z.string().trim().min(1).max(80), english: z.string().trim().max(80).optional() }),
  handler: async (ctx, i) => {
    const r = await findSkills(i.query, i.english);
    const shown = ctx.surface === "app" && showCard(ctx.turnId, { kind: "search", query: i.query, items: r.items, ...(r.note ? { note: r.note } : {}) });
    return {
      shown,
      results: r.items.map((x) => ({ title: x.title, url: x.url, what: x.what, reviewed: x.reviewed, license: x.license ?? "未写明", stars: x.stars })),
      ...(r.note ? { note: r.note } : {}),
      next: shown ? "结果已经以卡片显示在你的回复下面，用户在卡片上点「看看」审查、安装。用一两句话说说哪个最合适、为什么；不要说已经装好。" : `这里没有剪辑台的对话卡片：把合适的链接告诉用户，请他在 ${PRODUCT.name} 的 设置 › Skills 与插件 里粘贴链接安装。`,
    };
  },
});

registerTool({
  name: "propose_skill_install",
  title: "准备安装 Skill",
  description: `When the user gives a GitHub link to a Skill and wants it (装这个 / 用这个 Skill): fetch it, run ${PRODUCT.name}'s review, and show the install card under your reply — each Skill's purpose, licence, scripts and what the review flagged. The user installs (and switches on, 点名才用 by default) by clicking on the card; you cannot. Only github.com links (a repository, a /tree/ folder or a SKILL.md /blob/ link).`,
  input: z.object({ url: z.string().trim().min(1).max(2000) }),
  handler: async (ctx, i) => {
    if (!parseGitHubUrl(i.url)) throw new Error("只能装 GitHub 上的 Skill：请给 github.com 的仓库或文件夹链接（本机文件夹请在 设置 › Skills 与插件 里选）");
    const s = await stage(i.url);
    const names = s.candidates.map((c) => c.name);
    const shown = ctx.surface === "app" && showCard(ctx.turnId, { kind: "install", stagingId: s.stagingId, source: i.url, names });
    return {
      shown,
      skills: s.candidates.map((c) => ({ name: c.name, description: c.description, review: c.review.level, license: c.review.license.name, scripts: c.review.scripts.length, flagged: c.review.findings.filter((f) => f.level !== "green").map((f) => f.text) })),
      next: shown ? "审查卡已经显示在你的回复下面：用一两句话说说它是做什么的、审查里要注意什么，请用户在卡片上决定装不装。不要说已经装好。" : `这里没有剪辑台的对话卡片：请用户在 ${PRODUCT.name} 的 设置 › Skills 与插件 里粘贴这个链接安装。`,
    };
  },
});

registerTool({
  name: "import_overlay",
  title: "放上外部图形",
  description: "Put a transparent render made outside the editor onto the timeline as a full-frame graphic on the overlay track (like create_motion_graphic's output): a VP9-alpha .webm, a ProRes 4444 .mov, or a folder of RGBA PNG frames in name order (give fps); absolute path, at most 120 s. Render it in your own working folder first (a Skill's renderer, HyperFrames, Blender…); the file is copied into the app's cache, the original is left alone. start in seconds. Without an alpha channel it is refused unless opaque=true.",
  input: z.object({ projectId: z.string(), path: z.string().min(1).max(4096), start: z.number().nonnegative(), label: z.string().max(60).default("外部图形"), fps: z.number().min(1).max(120).optional(), opaque: z.boolean().default(false) }),
  mutates: true,
  handler: async (ctx, i) => {
    const job = ctx.services.jobs.start(i.projectId, "graphic", `放上外部图形：${i.label}`, async (report) => {
      report(0.1, "正在转换成剪辑台的透明视频");
      return importOverlay(ctx.services, i.projectId, i.path, { start: i.start, label: i.label, fps: i.fps, opaque: i.opaque, author: ctx.author, turnId: ctx.turnId });
    });
    const done = await ctx.services.jobs.settle(job.id, 10 * 60_000);
    if (done.status === "error") throw new Error(done.message ?? "导入失败");
    return done.status === "running" ? done : { ok: true, ...(done.result as object) };
  },
});
