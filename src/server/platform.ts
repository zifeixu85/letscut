import type { Hono } from "hono";
import { z } from "zod";
import { PRODUCT } from "../core/product.ts";
import { DRAFT_VIDEO, FINAL_VIDEO, IMAGE_DEFAULT, OVERSEAS, TEXT_IMAGE, type ModelInfo } from "../core/generate/models.ts";
import { MODEL_NOTES, tierOf, type Records } from "../core/generate/recommend.ts";
import { centerFor, type GenerationHub } from "./generate/center.ts";
import { EDITION } from "../core/edition/index.ts";
import { unitsToUsd } from "../core/keys/units.ts";
import { call, cloudSource, DEFAULT_PLATFORM, forgetModels, generationModels, KEY_UNREADABLE, KeyInput, platformBase, readKeyStatus, saveKey, secure, spentToday } from "./generate/client.ts";
import { registerKeysRoutes } from "./keys/routes.ts";
import { musicHooks } from "./generate/kinds.ts";
import { generationRecords } from "./generate/records.ts";
import { registerGenerationRoutes } from "./generate/routes.ts";
import "./generate/tools.ts";
import { readSettings, writeSettings, type Services } from "./services.ts";
import { windowOnly } from "./window-gate.ts";
import { registerTool } from "./tools.ts";

/**
 * The AI platform (its 接入协议): video and image models are used through it, never directly.
 * The platform client is src/server/generate/client.ts; spending goes through the confirmation card in
 * src/server/generate (the AI proposes, the user approves on the card, the server makes exactly that). This file
 * keeps the settings page's routes and the two free tools: the model list and a price check.
 */

export { DEFAULT_PLATFORM, KeyInput, PlatformError, saveKey } from "./generate/client.ts";

/**
 * `services` and `hub` (the chat, src/server/agent.ts) turn on the card's endpoints and the chat cards; without them
 * only the settings routes exist and nothing can be approved, so nothing is generated.
 */
export function registerPlatformRoutes(app: Hono, services?: Services, hub?: GenerationHub): void {
  registerKeysRoutes(app);
  app.get("/api/platform", async (c) => {
    const s = await readSettings();
    // with own keys (always in the share build, docs/keys.md) there is no platform account to show: the limits apply
    // to the services' prices, and the models are whatever the saved keys open
    if ((await cloudSource()) === "keys") {
      const limits = { maxPerCall: s.generationMaxPerCall, maxPerDay: s.generationMaxPerDay, spentToday: await spentToday() };
      const m = await generationModels().catch(() => null);
      return c.json({ source: "keys", edition: EDITION, configured: Boolean(m && (m.video.models.length || m.image.models.length || m.music.models.length)), limits, video: m?.video ?? null, image: m?.image ?? null });
    }
    const origin = await platformBase().catch(() => null);
    const read = origin ? await readKeyStatus(origin) : null;
    const key = read && "key" in read ? read.key : null;
    const limits = { maxPerCall: s.generationMaxPerCall, maxPerDay: s.generationMaxPerDay, spentToday: await spentToday() };
    const base = { source: "platform", edition: EDITION, url: s.platformUrl ?? DEFAULT_PLATFORM, configured: Boolean(key), fromEnv: Boolean(process.env.AICUT_PLATFORM_KEY), limits };
    // a key that is there but could not be read this time is not 「未连接」
    if (read && "unreadable" in read) return c.json({ ...base, configured: true, error: KEY_UNREADABLE });
    if (!key) return c.json(base);
    try {
      const o = await call<{ name: string; balance: number; available: number; low: boolean; credits_per_yuan?: number; node?: { name: string } }>("GET", "/api/tenant/overview");
      const m = await generationModels().catch(() => null);
      return c.json({ ...base, account: { name: o.name, available: o.available, balance: o.balance, low: o.low, perYuan: o.credits_per_yuan ?? 10, node: o.node?.name }, video: m?.video ?? null, image: m?.image ?? null });
    } catch (e) {
      return c.json({ ...base, error: e instanceof Error ? e.message : String(e) });
    }
  });
  // the key, the platform's address and the spending limits: only from the app window (src/server/window-gate.ts)
  app.put("/api/platform", async (c) => {
    const gate = windowOnly(c);
    if (gate) return gate;
    const body = z.object({
      url: z.string().url().optional(), key: KeyInput.nullable().optional(),
      maxPerCall: z.number().min(0).max(100_000).optional(), maxPerDay: z.number().min(0).max(1_000_000).optional(),
    }).parse(await c.req.json());
    if ((body.url !== undefined || body.key !== undefined) && EDITION === "share") return c.json({ error: `这个版本不接${PRODUCT.platform.nameZh}：在「设置 › 我的 Key」里填服务商的 Key`, code: "no_platform" }, 400);
    if (body.url !== undefined) {
      if (!secure(new URL(body.url))) throw new Error("平台地址必须是 https://");
      await writeSettings({ platformUrl: new URL(body.url).origin === DEFAULT_PLATFORM ? undefined : new URL(body.url).origin });
      forgetModels();
    }
    if (body.key !== undefined) { await saveKey(await platformBase(), body.key); forgetModels(); }
    if (body.maxPerCall !== undefined || body.maxPerDay !== undefined) await writeSettings({ ...(body.maxPerCall !== undefined ? { generationMaxPerCall: body.maxPerCall } : {}), ...(body.maxPerDay !== undefined ? { generationMaxPerDay: body.maxPerDay } : {}) });
    return c.json({ ok: true });
  });
  if (services) registerGenerationRoutes(app, services, hub);
}

/** A model as the AI sees it: the platform's entry, the tier we suggest, a line of facts, and the user's record with it. */
const forAi = (m: ModelInfo, records: Records) => ({
  ...m, tier: tierOf(m.key), ...(MODEL_NOTES[m.key] ? { note: MODEL_NOTES[m.key]!.pitch } : {}), ...(records[m.key] ? { yourRecord: records[m.key] } : {}),
});

registerTool({
  name: "list_generation_models",
  title: "可用的生成模型",
  description: `Video and image models available through ${PRODUCT.platform.toolNameEn} (the platform the user pays with credits; 1 元 = 10 积分): this account's default per kind, whether it may choose another model, each model's modes (text = text-to-video, image = first/last frame), params, prices, suggested tier (draft / final) and a line of facts, the user's record with it (versions made and kept), and the defaults propose_generation recommends from (draft and final video, picture, picture with Chinese text). Overseas models are listed: a frame of the user's footage sent to them leaves the country.`,
  input: z.object({}),
  handler: async (ctx) => {
    const m = await generationModels();
    const records = await generationRecords(centerFor(ctx.services)).catch(() => ({}));
    const kind = (k: typeof m.video) => ({ ...k, models: k.models.map((x) => forAi(x, records)) });
    return {
      canChoose: m.canChoose, video: kind(m.video), image: kind(m.image), music: musicHooks() ? kind(m.music) : { ...m.music, enabled: false, models: [] },
      defaults: { draft: DRAFT_VIDEO, final: FINAL_VIDEO, image: IMAGE_DEFAULT, textImage: TEXT_IMAGE },
      overseas: [...OVERSEAS],
      note: "价格单位是积分，1 元 = 10 积分。视频价格 = 每秒积分 × 秒数（键是参数组合，如 720p 或 720p·true 有声）。tier 是建议的档（draft 草稿 / final 定稿 / both）；yourRecord 是用户用这个模型做过几版（made）、现在留在时间线上几版（used），by 按用途分。不指定模型时 propose_generation 会按这些推荐。要生成就用 propose_generation 出确认卡。",
    };
  },
});

registerTool({
  name: "estimate_generation",
  title: "生成估价",
  description: "Price of an AI video or image (free, nothing is submitted), e.g. to answer 「这个大概多少钱」. It does not let you generate: to generate, call propose_generation, which prices every item itself and shows the card the user approves. Set first_frame / last_frame to true when you would pass them.",
  input: z.object({
    kind: z.enum(["video", "image"]),
    model: z.string().optional(), resolution: z.string().optional(), duration: z.number().int().min(1).max(30).optional(), aspect_ratio: z.string().optional(), audio: z.boolean().optional(),
    first_frame: z.boolean().optional(), last_frame: z.boolean().optional(),
    size: z.string().optional(), quality: z.string().optional(), references: z.number().int().min(0).max(16).optional(), prompt_chars: z.number().int().min(0).optional(),
  }),
  handler: async (_ctx, i) => {
    const r = i.kind === "video"
      ? await call<{ model: string; credits: number; per_second?: number; seconds?: number; resolution?: string; mode?: string }>("POST", "/v1/videos/estimate", { model: i.model ?? "video", resolution: i.resolution, duration: i.duration, aspect_ratio: i.aspect_ratio, audio: i.audio, first_frame: i.first_frame || undefined, last_frame: i.last_frame || undefined }, { retries: 2 })
      : await call<{ model: string; credits: number; held?: number }>("POST", "/v1/images/estimate", { model: i.model ?? "image", size: i.size, resolution: i.resolution, quality: i.quality, references: i.references, prompt_chars: i.prompt_chars ?? 200, n: 1 }, { retries: 2 });
    const s = await readSettings();
    const blocked = r.credits > s.generationMaxPerCall ? `超过一次确认的上限 ${s.generationMaxPerCall} 积分，用户要先在设置里调高` : undefined;
    // own keys (docs/keys.md): the service bills the user in US$, so the AI quotes that, not credits or 元
    const money = (await cloudSource()) === "keys" ? { usd: Math.round(unitsToUsd(r.credits) * 100) / 100, paidBy: "用户自己的 Key，服务商直接收费" } : { yuan: Math.round(r.credits * 10) / 100 };
    return { ...r, ...money, ...(blocked ? { blocked } : {}), next: "这只是报价。要生成就用 propose_generation 出确认卡，用户在卡上确认后才会提交。" };
  },
});
