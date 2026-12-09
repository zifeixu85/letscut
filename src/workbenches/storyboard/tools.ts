import { z } from "zod";
import { FILM_TRANSITIONS, MAX_SECONDS, SOUND_NAME, STAGE_NAME, Sound, askCap, filmFailedText, othersLine, tooLong, transitionId, versionProgress, type Shot, type Storyboard } from "../../core/storyboard/model.ts";
import { LONG_FILMS, LONG_SECONDS, MAX_PARTS, MIN_PARTS, SHORT_SECONDS, isLong, partProgress, partSeconds, partsOf } from "../../core/storyboard/parts.ts";
import { editorUrl, registerTool, type ToolContext } from "../../server/tools.ts";
import { browserHandoff } from "../../server/workbenches.ts";
import { addShot, editOneShot, removeShot } from "./actions.ts";
import { animateJob, editAndRedraw, askJob, boardOf, boardView, chooseEarlierJob, chooseJob, directionsJob, filmJob, NeedsChoice, NeedsOk, OthersOnTimeline, restoreVersionJob, soundJob, startFilm, transitionJob } from "./flow.ts";
import { placeShots } from "./place.ts";
import { boards } from "../../server/storyboard/store.ts";

/**
 * 剪辑台左侧的对话（和 Codex / Claude）做分镜，走和分镜看法一样的三步：一句话开始 → 出 3 个方向，用户挑一个 → 写分镜，
 * 用户要改哪儿就说一句 → 生成成品。一个项目一份分镜，都按项目 id 找。这一版只用代码动画和本机合成的音乐音效，只花 token，不花积分。
 */

/** 一个工具调用最多等多久（之后把还在跑的任务交回去，用 wait_job 接着等） */
const WAIT_MS = 4 * 60_000;
const Pid = z.string().min(1).describe("project id (prj_…): the project open in the editor, which holds the storyboard");

/** 剪辑台打开这个项目、切到分镜看法 */
export const storyboardUrl = (projectId: string, surface: "app" | "host" = "host"): string => `${editorUrl(projectId, surface)}&view=storyboard`;

const NEXT = {
  direction: "把 3 个方向给用户看（名字、一句话、情绪），推荐的是第一个；用户挑了就 storyboard_choose。都不想要：storyboard_ask 带上他的想法，会重出 3 个。",
  board: "把分镜给用户看（每镜：画面上的字、旁白、画面；第几镜出意外（turn）、第几镜揭晓答案（landing）；总长），用大白话说，不说「反差」「落点」「钩子」这些词。每镜先出一张示意图（still），点「生成成品」才做成动画。用户要改哪儿就 storyboard_ask（说的是某一镜就带 shotId）；想先看某一镜动起来就 storyboard_animate_shot；用户说好就 storyboard_produce。",
  film: "成片在做或做好了：做好后告诉用户长度、声音、出片体检的结果，在剪辑台里能接着剪。要换声音用 storyboard_sound。",
} as const;

/** 长片多给 AI 的一句：怎么看一段、怎么改一段 */
const longNext = (n: number): string => `这是分 ${n} 段的长片：shots 里每镜只有一行（第几段、画面上的字、旁白），outline 里是每段讲什么、做到哪；要看某一段的画面就 storyboard_get 带 part；用户说改哪一段就 storyboard_ask 带 part。`;

/** 一镜给 AI 看的全量：画面上的字、旁白、画面、情绪、长度，示意图和动画做到哪、自查 */
const shotForAi = (s: Shot, i: number) => ({
  shotId: s.id, n: i + 1, mood: s.mood, lines: s.lines, narration: s.narration, picture: s.picture, seconds: s.seconds, ...(s.bars ? { bars: s.bars } : {}),
  ...(s.frame.status === "ok" ? { still: "示意图出好了" } : s.frame.status === "failed" ? { still: `示意图没放：${s.frame.error ?? ""}` } : s.frame.status === "working" || s.frame.status === "waiting" ? { still: "示意图在出" } : {}),
  ...(s.clip.status !== "none" ? { clip: s.clip.status, ...(s.clip.error ? { error: s.clip.error } : {}), findings: s.clip.review?.findings.map((f) => f.what) ?? [] } : {}),
  ...(s.stale.length ? { redo: s.stale } : {}),
});

/** 长片的一镜只给一行：第几段、画面上的字、旁白；没做好的才说状态（每段做到哪在大纲里） */
const shotLine = (s: Shot, i: number, part: number) => ({
  shotId: s.id, n: i + 1, part, lines: s.lines, narration: s.narration,
  ...(s.frame.status !== "ok" && s.frame.status !== "none" ? { still: s.frame.status } : {}),
  ...(s.clip.status !== "none" ? { clip: s.clip.status } : {}),
  ...(s.stale.length ? { redo: s.stale } : {}),
});

/**
 * 长片给 AI 看的镜头（几十镜全量要几万字）：大纲（每段讲什么、多长，几镜、示意图和动画做好几镜、几镜在做）加每镜一行；
 * 带 part（1 起）只给那一段，每镜全量。
 */
function partsForAi(b: Pick<Storyboard, "parts" | "shots">, part?: number) {
  const groups = partsOf(b);
  const outline = groups.map((g) => ({ part: g.index + 1, title: g.part!.title, goal: g.part!.goal, seconds: partSeconds(g.shots), ...partProgress(g.shots) }));
  if (part === undefined) return { outline, shots: groups.flatMap((g) => g.shots.map((s, k) => shotLine(s, g.from + k, g.index + 1))) };
  const g = groups[part - 1];
  if (!g) throw new Error(`没有第 ${part} 段：这条分镜分 ${groups.length} 段`);
  return { outline, part: { part, title: g.part!.title, goal: g.part!.goal, bridge: g.part!.bridge, takeaway: g.part!.takeaway }, shots: g.shots.map((s, k) => shotForAi(s, g.from + k)) };
}

/** 给 AI 看的分镜：紧凑，只带它要转述给用户的东西。长片按段（partsForAi） */
async function forAi(ctx: ToolContext, projectId: string, part?: number) {
  const b = await boardView(ctx.services, (await boardOf(projectId)).id);
  const long = isLong(b);
  if (part !== undefined && !long) throw new Error("这条分镜没有分段：不带 part 再查一次");
  const url = storyboardUrl(b.projectId, ctx.surface ?? "host");
  const d = b.chosen !== undefined ? b.directions[b.chosen] : undefined;
  return {
    projectId: b.projectId, name: b.name, stage: `${b.stage}（${STAGE_NAME[b.stage]}）`, topic: b.brief.topic,
    ...(b.stage === "direction" ? { directions: b.directions.map((x, i) => ({ n: i + 1, name: x.name, oneLine: x.oneLine, look: (x as { look?: string }).look, emotion: x.emotion, aspect: x.aspect, why: x.why, opening: b.samples[String(i)]?.assetId ? "第 1 镜的示意图出好了，在分镜看法的卡片上" : undefined })) } : {}),
    // earlier versions of the board, kept before a direction change or a big rewrite: storyboard_restore_version brings one back
    ...(b.versions.length ? { versions: b.versions.map((v, k) => ({ version: k + 1, at: v.at, why: v.why, direction: v.chosenName, shots: v.shots.length, progress: versionProgress(v) })) } : {}),
    // the directions shown before 换三个, folded under the new ones: they can still be picked (storyboard_choose with earlier)
    ...(b.earlier.length ? { earlier: b.earlier.map((x, k) => ({ earlier: k + 1, at: x.at, directions: x.directions.map((d, i) => ({ n: i + 1, name: d.name, oneLine: d.oneLine })) })) } : {}),
    ...(d ? { direction: { name: d.name, oneLine: d.oneLine, emotion: d.emotion }, style: b.style?.name, ratio: b.brief.ratio } : {}),
    ...(long ? partsForAi(b, part) : { shots: b.shots.map(shotForAi) }),
    seconds: b.seconds, turn: b.turn || undefined, landing: b.landing || undefined, sound: SOUND_NAME[b.compose.sound],
    transition: FILM_TRANSITIONS.find((t) => t.id === transitionId(b))?.name,
    ...(b.film ? { film: { seconds: b.film.seconds, sfx: b.film.sfx, exported: b.compose.exported?.path, checkup: b.film.checkup, hook: b.film.hook } } : {}),
    lastSaid: b.chat.filter((c) => c.who === "ai").at(-1)?.text,
    // another film is on the timeline, not made from this storyboard: when the user asks how far it is, say both
    // 一镜到底: the film follows by itself once written; or it stopped there for the user to choose
    ...(b.autoFilm ? { autoFilm: b.autoFilm.waiting ? { waiting: b.autoFilm.waiting, next: "分镜写好了，生成成品前要用户选（分镜对话里写了选什么）：停下来问用户，他选了再 storyboard_produce 带上他选的。" } : { next: "分镜写好后应用会自己接着生成成品，不用再调 storyboard_produce。" } } : {}),
    ...(b.elsewhere ? { elsewhere: { say: othersLine(b.elsewhere), next: "用户问做到哪了、要看片子时，两条都说清楚：时间线上这条不是分镜做的；生成成品前会先问用户换掉它还是先不生成。" } } : {}),
    running: b.running,
    // the film did not come out: say where it stopped and why; storyboard_produce goes on from there (no animation redone)
    ...(b.filmError && !b.running ? { filmError: { ...b.filmError, say: filmFailedText(b.filmError.step, b.filmError.message), next: "告诉用户停在哪一步、为什么；用户说接着做就 storyboard_produce，做好的动画直接用，从这一步接着来。" } } : {}),
    // the export after 换转场 / 换声音 did not finish: the film to watch is still the one from before the change
    ...(b.unexported ? { unexported: { ...b.unexported, say: `换了${b.unexported.what}以后成片还没重新导出（${b.unexported.text}），现在能看的还是换之前那一份`, next: "告诉用户；要重新导出，请用户点分镜页成片卡上的「重试」。" } } : {}),
    // what to tell the user while the animations are made: how far, about how long still
    ...(b.singles ? { progress: b.singles.say.replace(/^正在/, "") } : b.pace ? { progress: `动画 ${b.pace.done}/${b.pace.total} 镜做好，${b.pace.working} 镜在做${b.pace.etaSeconds > 0 ? `，大约还要 ${Math.max(1, Math.round(b.pace.etaSeconds / 60))} 分钟` : ""}` } : {}),
    next: long ? `${NEXT[b.stage]}${longNext(b.parts.length)}` : NEXT[b.stage], page: url, browserHandoff: browserHandoff(url),
  };
}

async function settled(ctx: ToolContext, jobId: string, projectId: string) {
  const done = await ctx.services.jobs.settle(jobId, WAIT_MS);
  if (done.status === "error") throw new Error(done.message ?? "失败了");
  return { ...(done.status === "running" ? { job: { jobId, progress: done.progress, message: done.message, next: done.next } } : { result: done.result }), board: await forAi(ctx, projectId) };
}
const idOf = async (projectId: string) => (await boardOf(projectId)).id;

/** 给开分镜的 AI 说的那一句：一条分镜最长多长、要得更长会怎样（跟着分段长片开没开） */
const LENGTH_RULE = LONG_FILMS
  ? `a storyboard is at most about ${LONG_SECONDS / 60} minutes: longer than ${SHORT_SECONDS} seconds it is written in parts (an outline of ${MIN_PARTS}–${MAX_PARTS} parts first, then part by part, each part showing with its stills as it is written); asked longer than ${LONG_SECONDS / 60} minutes, it is written at ${LONG_SECONDS / 60} and the result's note says so (tell the user in those words).`
  : `a storyboard is at most about ${MAX_SECONDS} seconds (12 shots) for now: asked longer, it is written at ${MAX_SECONDS} and the result's note says so (tell the user in those words).`;

registerTool({
  name: "storyboard_start",
  title: "分镜：开始",
  description: `Make a whole explainer video from one idea, in the project open in the editor (its 分镜 view shows it as it is made). The AI first comes up with 3 creative directions (world, metaphor, a protagonist that runs through the film, an emotion curve with a turn and a landing, a music and a look written as numbers), each getting a still of its first shot in the background; let the user pick one (storyboard_choose). Then the storyboard is written and every shot gets a still (示意图) in the background, about a minute each; only storyboard_produce (or storyboard_animate_shot for one shot) animates them; storyboard_ask changes it in one sentence; storyboard_produce makes the finished video on the timeline: code animation, locally made background music and sound effects, captions of the narration (sound: music only by default; music + the computer's own free voice when the user asks). Only tokens are spent, never credits. projectId: the current project (left out only outside the editor: a new project is made). seconds is optional (about 60 when left out); ${LENGTH_RULE} notes: only what the user said about the video itself (audience, tone, things to avoid), close to their words — never how the steps run (picking, waiting, not producing yet): the notes go to every AI that writes the film as the user's own wishes. A project holds one storyboard: when it has one already, use storyboard_directions instead.`,
  input: z.object({ projectId: Pid.optional(), topic: z.string().trim().min(1).max(200), seconds: z.number().min(15).max(900).optional(), notes: z.string().max(400).optional().describe("what the user wants of the video itself (audience, tone, things to avoid); not the workflow") }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await startFilm(ctx.services, i);
    const out = await settled(ctx, r.job.id, r.board.projectId);
    return i.seconds && i.seconds > askCap() ? { ...out, note: tooLong(i.seconds) } : out;
  },
});

registerTool({
  name: "storyboard_get",
  title: "分镜：查看",
  description: "The project's storyboard as it stands: its stage (方向 / 分镜 / 成片), the 3 directions or the chosen one, every shot (words on screen, narration, picture, place in the emotion curve, seconds, state, self-check findings), the sound, the finished film and its checkup, and what to do next. A long film (in parts): its outline (each part's title, what it makes clear, length, how many shots are drawn and animated) and one short line a shot (part, words on screen, narration); with part, that part's shots in full. Without projectId: the projects that have a storyboard.",
  input: z.object({ projectId: Pid.optional(), part: z.number().int().min(1).optional().describe("a long film (in parts) only: that part (1 起) with its shots in full") }),
  handler: async (ctx, i) => {
    if (!i.projectId) return (await boards().list()).map((b) => ({ projectId: b.projectId, name: b.name, shots: b.shots.length, updatedAt: b.updatedAt }));
    // no storyboard yet is an answer, not an error
    if (!(await boards().byProject(i.projectId))) return { projectId: i.projectId, storyboard: null, next: "这个项目还没有分镜：用户要从一个想法做讲解片，就 storyboard_start（projectId 填它）。" };
    return forAi(ctx, i.projectId, i.part);
  },
});

registerTool({
  name: "storyboard_choose",
  title: "分镜：选方向",
  description: "The user picked one of the 3 directions (n: 1–3): the storyboard is written for it (the picture size follows the direction). Picking another direction later rewrites the storyboard. The user may have clicked it in the 分镜 view already (the page then says the same words in the chat): call it the same way, it joins the writing under way, and a direction already written is not written again. Switching from a direction whose pictures are made (or being drawn, or filmed) answers needsOk with what would be lost and does nothing: ask the user in those words, then call again with replace: true if they agree.",
  input: z.object({
    projectId: Pid, n: z.number().int().min(1).max(3),
    replace: z.boolean().optional().describe("the user agreed to lose what was made for the current direction (needsOk said what)"),
    earlier: z.number().int().min(1).max(3).optional().describe("pick from a batch shown before 换三个 (1 = the latest, as storyboard_get lists them): that batch comes back as the current three"),
    then: z.enum(["produce"]).optional().describe("［一镜到底］ only: once the storyboard is written the app itself goes on to make the film (as storyboard_produce), also when it is written later (a retry) and your turn has ended. When the timeline holds another film or shots put there by hand, it stops and the board says what the user has to choose"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    try {
      const b = await boardOf(i.projectId);
      const o = { replace: i.replace, ...(i.then ? { then: i.then } : {}) };
      const job = i.earlier ? await chooseEarlierJob(ctx.services, b, i.earlier - 1, i.n - 1, o) : await chooseJob(ctx.services, b, i.n - 1, o);
      return await settled(ctx, job.id, i.projectId);
    } catch (e) {
      // switching would lose pictures already made: nothing done yet, ask the user first
      if (e instanceof NeedsOk) return { needsOk: `${e.message}先这样问用户；他同意了再调一次，带 replace: true。`, board: await forAi(ctx, i.projectId) };
      throw e;
    }
  },
});

registerTool({
  name: "storyboard_directions",
  title: "分镜：再出方向",
  description: "Come up with 3 new directions: more: true leaves out the ones shown before (换三个); ask: the user's idea for them (\"用厨房里的东西讲\"). A 换三个 already under way (clicked in the 分镜 view) is joined, not started twice.",
  input: z.object({ projectId: Pid, more: z.boolean().optional(), ask: z.string().max(400).optional() }),
  mutates: true,
  handler: async (ctx, i) => settled(ctx, (await directionsJob(ctx.services, await boardOf(i.projectId), { more: i.more, ask: i.ask })).id, i.projectId),
});

registerTool({
  name: "storyboard_ask",
  title: "分镜：一句话改",
  description: `Change the storyboard the way the user said it, in their words (\`text\`). With shotId only that shot changes; without, the whole storyboard follows the sentence and the shots it does not touch stay word for word (\"开头更抓人\", \"加一个反转\", \"结尾留余味\", \"换个比喻\"). Before there is a storyboard, it asks for 3 new directions with this idea. What was made for unchanged shots is kept. A long film (in parts): with part (1 起) only that part changes; without, the AI first picks the parts the sentence is about and writes only those again (adding, taking out or moving a part changes the outline first).${LONG_FILMS ? " A short film asked longer than 90 seconds (\"做成 4 分钟\", \"分段讲\") is written again as a long film: an outline, its shots now as part 1, the other parts new; the short one is kept as an earlier version." : ""}`,
  input: z.object({ projectId: Pid, text: z.string().trim().min(1).max(400), shotId: z.string().optional(), part: z.number().int().min(1).optional() }),
  mutates: true,
  handler: async (ctx, i) => settled(ctx, (await askJob(ctx.services, await idOf(i.projectId), i.text, i.shotId, i.part)).id, i.projectId),
});

registerTool({
  name: "storyboard_edit",
  title: "分镜：手动改字",
  description: "Edit by hand what the user spelled out exactly (storyboard_ask for anything said loosely): one shot's narration, picture or words on screen (lines); add a shot after another; remove a shot. The result says what has to be made again for that shot only.",
  input: z.object({
    projectId: Pid,
    shot: z.object({ shotId: z.string(), narration: z.string().max(400).optional(), picture: z.string().min(1).max(1000).optional(), lines: z.array(z.string().max(60)).max(3).optional() }).optional(),
    addShot: z.object({ after: z.string().optional(), picture: z.string().min(1).max(1000), narration: z.string().max(400).default("") }).optional(),
    removeShotId: z.string().optional(),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const id = await idOf(i.projectId);
    let redo: unknown;
    const who = { author: ctx.author, ...(ctx.turnId ? { turnId: ctx.turnId } : {}) };
    // the edits and the stills drawn again for them: one undo step
    await editAndRedraw(ctx.services, id, "分镜：手动改字", async () => {
      if (i.shot) { const { shotId, ...patch } = i.shot; redo = (await editOneShot(id, shotId, patch, who)).redo; }
      if (i.addShot) { const { after, ...shot } = i.addShot; await addShot(id, { ...shot, method: "code" }, after, who); }
      if (i.removeShotId) await removeShot(id, i.removeShotId, who);
    }, [i.shot?.shotId, i.removeShotId].filter((x): x is string => Boolean(x)));
    return { ...(redo ? { redo } : {}), board: await forAi(ctx, i.projectId) };
  },
});

registerTool({
  name: "storyboard_produce",
  title: "分镜：生成成品",
  description: "The user said the storyboard is good: make the finished video. Each shot's code animation is written, rendered locally and self-checked; shots are timed to the music's bars; the background music is made locally; sound effects land on what happens in the picture; the narration becomes captions (read by the computer's free voice too when the sound is music + voice). It lands on the project's timeline (each clip knows its shot), exported with the 出片体检; after it the user can fine-tune on the timeline. Unchanged shots are not made again. Only tokens are spent. A film already being made (clicked in the 分镜 view) is joined, not started twice.",
  input: z.object({
    projectId: Pid,
    placed: z.enum(["keep", "fresh"]).optional().describe("the timeline already has some of these shots put there by hand (needsChoice said so): keep = fill in music, effects and captions around them (the default to offer), fresh = take them away and lay the film out again"),
    others: z.enum(["replace"]).optional().describe("another film is on the timeline, not made from this storyboard (needsChoice said so), and the user said to take it away: everything on the timeline that is not this storyboard's goes, in the same undo step as the film. Only when the user chose it, never on your own, not in 一镜到底 either"),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    try {
      return await settled(ctx, (await filmJob(ctx.services, await idOf(i.projectId), { placed: i.placed, others: i.others })).id, i.projectId);
    } catch (e) {
      // another film on the timeline: nothing done yet; the user chooses, also in 一镜到底 (it would be laid on top of it)
      if (e instanceof OthersOnTimeline) return { needsChoice: `${e.message}停下来问用户两种里选哪种：换掉时间线上的（推荐：那些片段拿掉，和成品是同一步，可以撤销；素材还在），还是先不生成。他选了换掉再调一次，带 others: "replace"。一镜到底里也停下来问，不替用户选。`, board: await forAi(ctx, i.projectId) };
      // shots already on the timeline: nothing done yet, ask the user first
      if (e instanceof NeedsChoice) return { needsChoice: `${e.message}问用户两种里选哪种：在上面补配乐、音效、字幕（推荐：画面不动，放的是旧动画的换成新的，已有的字幕和音乐不再放），还是拿掉它们重新排。他选了再调一次，带 placed: keep 或 fresh。`, board: await forAi(ctx, i.projectId) };
      throw e;
    }
  },
});

registerTool({
  name: "storyboard_animate_shot",
  title: "分镜：先做一镜的动画",
  description: "Animate one shot now, before the whole film (the user wants to see shot n move: \"先做第 3 镜的动画\"), or make it again after it was changed. Low thinking by default (a few minutes); fine=true makes it again from scratch with the default thinking (about three times as long, a fuller picture): only when the user is not happy with this shot's animation and asks for a finer one (\"用更细的再做一次\"). The other shots keep their stills; storyboard_produce later uses this animation as it is. Only tokens. It runs in the background: tell the user it is being made and shows on the shot's card. A shot already being animated (clicked in the 分镜 view) is joined. When it is done and the film is already on the timeline, put it there with storyboard_place_shot.",
  input: z.object({ projectId: Pid, shotId: z.string(), fine: z.boolean().optional().describe("用更细的再做一次：默认思考、从头做") }),
  mutates: true,
  handler: async (ctx, i) => {
    const job = await animateJob(ctx.services, await idOf(i.projectId), i.shotId, { fine: i.fine === true });
    const board = await forAi(ctx, i.projectId);
    return {
      job: { jobId: job.id, message: job.message },
      // without this the AI can sit on wait_job for half an hour without a word; say first what is happening and about how long
      next: `在后台做${board.progress ? `（${board.progress}）` : ""}。先跟用户说一句在做哪几镜、大约还要多久、可以先去干别的，再 wait_job（timeout 300）；还没做完就把它返回的 message 用一句话告诉用户再接着等，不要不说话连着调。分镜看法的卡片上看得到每镜第几轮。做好后，时间线上已经有这一镜（生成过成品，或手放过）就用 storyboard_place_shot 换上去，不要自己用修改时间线换。`,
      board,
    };
  },
});

registerTool({
  name: "storyboard_place_shot",
  title: "分镜：换上时间线",
  description: "Put the new animation of shots made again on their own (storyboard_animate_shot, done) on the timeline, where those shots are now (put there by the film or by hand), at the new animation's own length. Everything after each shot — the next shots, captions, sound effects, voice — moves along by the difference (longer: room is made after it; shorter: the rest closes up; the music bed plays longer or shorter, like a ripple edit). When the shot's narration was changed, its voice is read again with this Mac's own voice (free) and its captions follow the new line. One undo step. Use this after redoing a shot instead of swapping clips yourself with the timeline tools (a swap by hand leaves the shots after it where they were when the length changes). A shot not on the timeline yet goes there with storyboard_produce. Returns per shot how many seconds longer (negative: shorter) and whether the voice was redone.",
  input: z.object({ projectId: Pid, shotIds: z.array(z.string()).min(1).max(30) }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await placeShots(ctx.services, await idOf(i.projectId), i.shotIds);
    return {
      ...r,
      next: "告诉用户换上了第几镜、长了或短了几秒、后面都跟着挪了；可以用 look_at_video 看一眼接缝。",
      board: await forAi(ctx, i.projectId),
    };
  },
});

registerTool({
  name: "storyboard_restore_version",
  title: "分镜：换回之前那一版",
  description: "Bring back an earlier version of the storyboard (one kept before a direction change or a big rewrite; storyboard_get lists them as versions, 1 = the latest). The current one is kept as a version too, nothing is lost; it is one undo step. That version's animations are used as they are, nothing is animated again; the timeline is not changed until the film is made again.",
  input: z.object({ projectId: Pid, version: z.number().int().min(1).max(5) }),
  mutates: true,
  handler: async (ctx, i) => {
    await restoreVersionJob(ctx.services, await idOf(i.projectId), i.version - 1);
    return { board: await forAi(ctx, i.projectId) };
  },
});

registerTool({
  name: "storyboard_transition",
  title: "分镜：换转场",
  description: "The transition between shots (default 叠化 fade, half a beat long, on the cut): fade (叠化), dip-black (闪黑), blur (模糊) or cut (硬切, none). With a finished film only the transitions change and it is exported again; nothing is drawn again.",
  input: z.object({ projectId: Pid, transition: z.enum(["fade", "dip-black", "blur", "cut"]) }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await transitionJob(ctx.services, await idOf(i.projectId), i.transition);
    return r.job ? settled(ctx, r.job.id, i.projectId) : { board: await forAi(ctx, i.projectId) };
  },
});

registerTool({
  name: "storyboard_sound",
  title: "分镜：换声音",
  description: "The sound the user chose: music (只有音乐 + 旁白字幕, the default) or voice (音乐 + 本机免费配音, the music about 14 dB under the voice). With a finished film only the levels change and it is exported again; nothing is drawn again.",
  input: z.object({ projectId: Pid, sound: Sound }),
  mutates: true,
  handler: async (ctx, i) => {
    const r = await soundJob(ctx.services, await idOf(i.projectId), i.sound);
    return r.job ? settled(ctx, r.job.id, i.projectId) : { board: await forAi(ctx, i.projectId) };
  },
});
