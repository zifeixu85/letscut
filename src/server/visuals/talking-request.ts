import { PRODUCT } from "../../core/product.ts";
import { existsSync } from "node:fs";
import { z } from "zod";
import type { Project } from "../../core/model.ts";
import { speechSpans } from "../../core/speech-spans.ts";
import { photoAvatarClip } from "../../core/visuals/talking.ts";
import { centerFor } from "../generate/center.ts";
import type { ToolContext } from "../tools.ts";
import { footageAsset } from "./actions.ts";
import { probeCached } from "./broll.ts";
import { offerTalkTask, runningTalk } from "./talking-task.ts";
import { talkEstimate, type TalkEstimate } from "./talking.ts";

/**
 * The AI gets a talking photo ready; the person starts it. Spending and sending someone's photo and voice stay in the
 * the app window (只在窗口里确认): this checks what is needed and prices it, then leaves a task on
 * the 「AI 生成」 dock, filled in, with a line in the chat. Nothing opens by itself. A task holds no
 * consent and cannot start anything: POST …/talking needs the window secret and the box the user ticks there.
 */

export const TalkPrepare = z.object({
  projectId: z.string().describe("项目 id，如 prj_xxx"),
  photo: z.string().min(2).optional().describe("图片素材 id 或绝对路径；不传就用角落里已有的照片头像"),
  model: z.string().min(1).max(80).optional().describe("平台模型 key；不传用平台默认"),
  resolution: z.string().max(20).optional(),
  scope: z.enum(["first", "all"]).default("first"),
  mode: z.enum(["corner", "full"]).default("corner"),
});
export type TalkPrepare = z.infer<typeof TalkPrepare>;

type Photo = { assetId: string } | { path: string };

const PHOTO_RULE = "照片只能是用户本人或已获本人授权的人";

/** The photo to use, or what is wrong with the one asked for; null when none was given and none is in the corner. */
async function findPhoto(p: Project, wanted?: string): Promise<Photo | { problem: string } | null> {
  const id = wanted ?? photoAvatarClip(p)?.assetId;
  if (!id) return null;
  const asset = p.assets.find((a) => a.id === id);
  if (!asset) return existsSync(id) && (await probeCached(id))?.kind === "image" ? { path: id } : { problem: `读不到这张图片：${id}` };
  if (asset.kind !== "image") return { problem: `「${asset.name}」不是图片` };
  return existsSync(asset.path) ? { assetId: asset.id } : { problem: `读不到「${asset.name}」，文件可能移动或删掉了` };
}

const modelList = (est: TalkEstimate) => est.models.map((m) => ({ key: m.key, name: m.name, vendor: m.vendor, crossBorder: m.crossBorder, resolutions: m.resolutions, perSecond: m.perSecond, maxSeconds: m.maxSeconds }));

/** What to do about each thing still missing. */
function missing(p: Project, photo: Awaited<ReturnType<typeof findPhoto>>, est: TalkEstimate) {
  const needs: string[] = [];
  const steps: string[] = [];
  if (!photo || "problem" in photo) {
    needs.push("photo");
    steps.push(`${photo ? `${photo.problem}。` : ""}问用户要一张照片，不要自己从项目里猜（${PHOTO_RULE}）`);
  }
  if (!est.pieces) {
    const heard = speechSpans(p).length > 0;
    needs.push(heard ? "transcript" : "voice");
    steps.push(heard ? "有声音但还没有文稿：先用 transcribe 识别" : "时间线上没有人声：先用 create_voiceover 配音，没有文稿就问用户要说什么");
  }
  return { needs, steps };
}

function nextStep(est: TalkEstimate, name: string, surface?: "app" | "host"): string {
  const abroad = est.crossBorder ? `${name} 在境外：回复里要告诉用户照片和声音会发到境外处理。` : "";
  const where = surface === "app"
    ? "已经填好放进右下角「AI 生成」，等用户确认，聊天里也有「去确认」。"
    : `已经填好在等用户：请用户到 ${PRODUCT.name} 窗口打开这个项目，在右下角「AI 生成」里确认（在别的页面里确认不了）。`;
  return `${abroad}${where}告诉用户要做多少、多少积分，然后结束这一轮。同意和开始都只能用户本人在窗口里点：不能替用户勾同意框，不能自己开始，也不要说已经生成。${PHOTO_RULE}。`;
}

/**
 * Check everything a run needs. Ready: leave the task on the dock. Not ready: say what is needed first, leaving the
 * project as it was. The photo joins the project last, so the panel can show the person what would be sent.
 */
export async function prepareTalking({ services, author, turnId, surface }: ToolContext, input: TalkPrepare) {
  if (runningTalk(services.jobs, input.projectId)) return { ok: false, running: true, next: "这个项目已经有一条照片说话在生成：告诉用户等它做完，进度在右下角「AI 生成」里。" };
  const p = await services.store.get(input.projectId);
  const est = await talkEstimate(p, { model: input.model, resolution: input.resolution, scope: input.scope });
  if (est.platform !== "ok") return { ok: false, needs: ["platform"], message: est.message, next: "把这句话告诉用户，这一步现在做不了。" };
  if (input.model && est.model !== input.model) return { ok: false, needs: ["model"], models: modelList(est), next: "平台上没有这个模型：从 models 里选，或者不传 model 用默认的。" };
  const photo = await findPhoto(p, input.photo);
  const { needs, steps } = missing(p, photo, est);
  if (needs.length) return { ok: false, needs, images: p.assets.filter((a) => a.kind === "image" && a.role !== "graphic").map((a) => ({ id: a.id, name: a.name })), next: `${steps.join("；")}。都好了再调用一次。` };
  if (est.blocked) return { ok: false, blocked: est.blocked, credits: est.credits, next: `超过了用户设的花费上限：告诉用户，上限只能用户本人在 ${PRODUCT.name} 窗口的设置里改。` };
  const assetId = await footageAsset(services, p.id, photo as Photo, { author, turnId, label: "导入头像照片" });
  const task = await offerTalkTask(services, await services.store.get(p.id), {
    photo: { assetId }, model: est.model!, ...(est.resolution ? { resolution: est.resolution } : {}), scope: input.scope, mode: input.mode,
    quote: { pieces: est.pieces, seconds: est.seconds, credits: est.credits ?? 0 },
  });
  if (!task) return { ok: false, running: true, next: "这个项目已经有一条照片说话在生成：告诉用户等它做完，进度在右下角「AI 生成」里。" };
  // the line under the AI's reply: 「去确认」 opens the dock at this task
  if (surface === "app") centerFor(services).hub?.attach(p.id, { generation: { planId: `talk:${task.id}` } }, turnId);
  const name = est.models.find((m) => m.key === est.model)?.name ?? est.model!;
  return {
    ok: true, model: est.model, modelName: name, resolution: est.resolution, scope: input.scope, mode: input.mode, pieces: est.pieces, seconds: est.seconds, credits: est.credits,
    crossBorder: Boolean(est.crossBorder), typicalSeconds: est.typicalSeconds, models: modelList(est), next: nextStep(est, name, surface),
  };
}
