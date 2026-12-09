import type { Context, Hono } from "hono";
import { z } from "zod";
import { DRAFT_VIDEO, FINAL_VIDEO, fitParams, IMAGE_DEFAULT, OVERSEAS, TEXT_IMAGE } from "../../core/generate/models.ts";
import { clipsShowing, GenKind, GenParams, groupItems, groupOf, isGeneration, ItemEdit, MusicParams, pendingTotal, planStatus, round2, spentOn, type GenItem, type GenPlan, type TakeStatus } from "../../core/generate/plan.ts";
import { sendFile } from "../app.ts";
import { readSettings, type Services } from "../services.ts";
import { fromWindow, windowOnly } from "../window-gate.ts";
import { allowanceState, grantAllowance, stopAllowance } from "./allowance.ts";
import { approve, decline, GenerationConflict, retry, useTake } from "./approve.ts";
import { centerFor, type GenerationCenter, type GenerationHub } from "./center.ts";
import { estimateCredits, framePath, generationModels, spentToday } from "./client.ts";
import { ExtendAsk, extendCard, extendPrice, ExtendRefused } from "./extend.ts";
import { musicHooks, voiceHooks } from "./kinds.ts";
import { quoteCredits, repriceVoice } from "./voice-card.ts";
import { groupView, versionOf, versionTags } from "./groups.ts";
import { generationRecords } from "./records.ts";
import { RerollChange, rerollNow, rerollPrice, RerollRefused } from "./reroll.ts";
import { takeBack } from "./swap.ts";
import { voiceoverGroups } from "./voiceovers.ts";
// the AI 音乐 session's steps (and its fit_music tool): outside the platform.ts import chain
import "./music.ts";
import { settleLedger } from "./ledger.ts";
import { resumeAll } from "./runner.ts";
import { AppError, errorWords, userText } from "../base/app-error.ts";
import { requestLang, wordsOf } from "../base/words.ts";

/**
 * The card's endpoints. Approving lives here and only here: these are page requests (the local-origin guard and the
 * x-aicut-client header keep other sites out), not tools, so the AI — whose only door is /api/tools through the MCP
 * proxy — cannot approve its own card.
 */

export interface PlanItemView extends GenItem {
  modelName?: string;
  overseas?: boolean;
  /** every version of its group (rerolls included) that is made or being made, by number */
  versions: Array<{ takeId: string; n: number; status: TakeStatus; assetId?: string; itemId: string }>;
  /** versions of its group on the timeline now */
  placed: Array<{ takeId: string; clipId: string; start: number }>;
}
export interface PlanView extends Omit<GenPlan, "items"> {
  status: ReturnType<typeof planStatus>;
  waiting: number;
  spent: number;
  items: PlanItemView[];
  /** the project's frame size: the ratio a model picker fits each offer to */
  canvas?: { width: number; height: number };
}

async function view(c: GenerationCenter, plan: GenPlan, all?: readonly GenPlan[]): Promise<PlanView> {
  const names = new Map<string, string>();
  // the model names are only labels on the list: when the platform does not answer, each line shows its model key
  const catalog = await generationModels().catch(() => null);
  for (const m of [...(catalog?.video.models ?? []), ...(catalog?.image.models ?? []), ...(catalog?.music.models ?? [])]) names.set(m.key, m.name);
  // the project gives the frame size and where versions are placed: a card of a project that cannot be read is still
  // listed, without them
  const project = await c.services.store.get(plan.projectId).catch(() => null);
  const plans = (all ?? (await c.list(plan.projectId))).map((p) => (p.id === plan.id ? plan : p));
  return {
    ...plan, status: planStatus(plan), waiting: pendingTotal(plan), spent: spentOn(plan),
    ...(project ? { canvas: { width: project.settings.width, height: project.settings.height } } : {}),
    items: plan.items.map((i) => {
      const versions = groupItems(plans, groupOf(i)).flatMap(({ item }) => item.results.filter((t) => t.status !== "failed").map((t) => ({ takeId: t.id, n: t.n, status: t.status, itemId: item.id, ...(t.assetId ? { assetId: t.assetId } : {}) }))).sort((a, b) => a.n - b.n);
      const byAsset = new Map(versions.filter((v) => v.assetId).map((v) => [v.assetId!, v.takeId]));
      const placed = project ? clipsShowing(project, new Set(byAsset.keys())).map(({ clip, version }) => ({ takeId: byAsset.get(version)!, clipId: clip.id, start: round2(clip.start / 1e6) })).sort((x, y) => x.start - y.start) : [];
      return { ...i, modelName: names.get(i.model), overseas: OVERSEAS.has(i.model) || undefined, versions, placed };
    }),
  };
}

async function limits() {
  const s = await readSettings();
  // windowOnly: approving needs the app window (false only on a dev server with the gate off), so a page outside
  // it says where to confirm instead of offering a button the server would refuse
  return { perCard: s.generationMaxPerCall, perDay: s.generationMaxPerDay, spentToday: await spentToday(), windowOnly: !fromWindow(undefined) };
}

/** a refusal in the asking page's language, with its key when it has one (app-error.md) */
function failure(cx: Context, e: unknown): { error: string; code?: string; params?: Record<string, string | number> } {
  const words = errorWords(e);
  return { error: userText(e, requestLang(cx.req.header("x-aicut-lang"))), ...(words ? { code: words.key, ...(words.params ? { params: words.params } : {}) } : {}) };
}

export function registerGenerationRoutes(app: Hono, services: Services, hub?: GenerationHub): void {
  const c = centerFor(services);
  if (hub) c.hub = hub;
  void resumeAll(c).then((n) => { if (n) process.stdout.write(`继续生成 ${n} 个版本\n`); }, (e: unknown) => process.stderr.write(`继续生成失败：${String(e)}\n`));
  const chatId = async (pid: string) => (c.hub ? (await c.hub.history(pid).catch(() => ({ id: undefined }))).id : undefined);
  const state = async (pid: string) => ({ limits: await limits(), allowance: allowanceState(pid, await chatId(pid)) });
  const conflict = async (cx: Context, e: unknown) => {
    if (e instanceof GenerationConflict) return cx.json({ error: e.message, code: e.code, plan: await view(c, e.plan), ...(await state(e.plan.projectId)) }, 409);
    throw e;
  };

  /** the models the card offers, with the chosen defaults */
  /**
   * The platform's price of each model in a model list, for one item as it stands (its stills, references, words):
   * the list then shows what the card will (canvas 11-13: 列表写 1.1、生成框写 1.73). Free; answers are kept 5 minutes.
   */
  app.post("/api/generation/estimate", async (cx) => {
    const b = z.object({
      kind: GenKind, rows: z.array(z.object({ model: z.string().max(80), params: GenParams })).min(1).max(30),
      first: z.boolean().optional(), last: z.boolean().optional(), references: z.number().int().min(0).max(16).optional(),
      promptChars: z.number().int().min(0).max(20_000).optional(), music: MusicParams.optional(),
    }).parse(await cx.req.json());
    const extra = { first: b.first, last: b.last, references: b.references, promptChars: b.promptChars, music: b.music };
    const answers: Array<number | null> = [];
    // a few at a time: a list of models is asked together when it opens
    for (let k = 0; k < b.rows.length; k += 4) {
      answers.push(...await Promise.all(b.rows.slice(k, k + 4).map((r) =>
        estimateCredits(b.kind, r.model, r.params, extra).catch((e: unknown) => {
          console.warn(`估不出 ${r.model} 的价钱：${e instanceof Error ? e.message : String(e)}`);
          return null;
        }))));
    }
    // in the order the list was sent (the model catalog's), whichever price came back first
    return cx.json({ prices: Object.fromEntries(b.rows.map((r, i) => [r.model, answers[i] ?? null])) });
  });

  app.get("/api/generation/models", async (cx) => {
    const m = await generationModels();
    // music only once the AI 音乐 hooks are in: before that a music card could not be made anyway
    return cx.json({ ...m, music: musicHooks() ? m.music : { ...m.music, enabled: false }, overseas: [...OVERSEAS], defaults: { draft: DRAFT_VIDEO, final: FINAL_VIDEO, image: IMAGE_DEFAULT, textImage: TEXT_IMAGE } });
  });

  /** 「你的记录」: per model, versions made and versions on a timeline now (all projects on this computer) */
  app.get("/api/generation/records", async (cx) => cx.json({ records: await generationRecords(c) }));

  app.get("/api/generation/:pid/plans", async (cx) => {
    const pid = cx.req.param("pid");
    const plans = await c.list(pid);
    // a paid version whose ledger line could not be written then is written now (src/server/generate/ledger.ts)
    if (plans.some((p) => p.items.some((i) => i.results.some((t) => t.unrecorded)))) void settleLedger(c, pid).catch((e: unknown) => console.error("补记账本失败", e));
    return cx.json({ plans: await Promise.all(plans.slice(0, 30).map((p) => view(c, p, plans))), voiceovers: await voiceoverGroups(c, pid), ...(await state(pid)) });
  });

  app.get("/api/generation/:pid/plans/:planId", async (cx) => {
    const pid = cx.req.param("pid");
    return cx.json({ plan: await view(c, await c.get(pid, cx.req.param("planId"))), ...(await state(pid)) });
  });

  /**
   * What reading a line would cost now (free; nothing is read): the 「配音」 button's price, and whether a click outside
   * the window would only make a card (windowOnly). credits in the card's unit (我的声音: 1 元 = 10 积分, yuan as said).
   */
  app.post("/api/generation/:pid/voice-quote", async (cx) => {
    const pid = cx.req.param("pid");
    const b = z.object({ text: z.string().min(1).max(4000), voice: z.string().max(160).optional(), start: z.number().min(0).default(0), rate: z.number().min(90).max(360).optional(), lang: z.string().max(20).optional(), replaceClipId: z.string().max(40).optional() }).parse(await cx.req.json());
    const hooks = voiceHooks();
    if (!hooks) throw new AppError("generate.server.voiceNotReady", { status: 503 });
    const ask = { projectId: pid, text: b.text, start: b.start, ...(b.voice ? { voice: b.voice } : {}), ...(b.rate !== undefined ? { rate: b.rate } : {}), ...(b.lang ? { lang: b.lang } : {}), ...(b.replaceClipId ? { replaceClipId: b.replaceClipId } : {}) };
    try {
      const q = await hooks.quote(services, ask);
      return cx.json({ paid: q.paid, cached: q.cached, voiceName: q.voiceName, credits: quoteCredits(q), ...(q.yuan !== undefined ? { yuan: q.yuan } : {}), ...(q.seconds !== undefined ? { seconds: q.seconds } : {}), windowOnly: !fromWindow(undefined) });
    } catch (e) {
      return cx.json(failure(cx, e), 400);
    }
  });

  /** price edits the user is making on the card (free; nothing is saved) */
  app.post("/api/generation/:pid/plans/:planId/price", async (cx) => {
    const pid = cx.req.param("pid");
    const body = z.object({ items: z.array(ItemEdit).min(1).max(20) }).parse(await cx.req.json());
    const plan = await c.get(pid, cx.req.param("planId"));
    const project = await services.store.get(pid);
    const catalog = await generationModels();
    const items = await Promise.all(body.items.map(async (e) => {
      const item = plan.items.find((i) => i.id === e.id);
      if (!item) return { id: e.id, error: wordsOf(requestLang(cx.req.header("x-aicut-lang")), "generate.server.noItem"), errorMsg: { key: "generate.server.noItem" } };
      if (!isGeneration(item)) {
        // a line to read, priced as edited (a copy: nothing is saved)
        const line = structuredClone(item);
        await repriceVoice(c, pid, line, e.prompt);
        return line.credits === null ? { id: e.id, model: line.model, params: {}, notes: [], error: line.estimateError ?? "估不出价格" } : { id: e.id, model: line.model, params: {}, notes: [], credits: line.credits, voice: line.voice };
      }
      const model = e.model ?? item.model;
      const fit = item.kind === "music" ? { params: {}, notes: [] } : fitParams(catalog[item.kind].models.find((m) => m.key === model), item.kind, { ...item.params, ...e.params }, project.settings, e.stage ?? item.stage);
      const music = item.kind === "music" ? { ...item.music, ...e.music } : undefined;
      try {
        const credits = await estimateCredits(item.kind, model, fit.params, { first: Boolean(item.first), last: Boolean(item.last), references: item.references?.length ?? 0, promptChars: (e.prompt ?? item.prompt).length, music });
        return { id: e.id, model, params: fit.params, notes: fit.notes, credits, ...(music ? { music } : {}) };
      } catch (err) {
        return { id: e.id, model, params: fit.params, notes: fit.notes, error: err instanceof Error ? err.message : String(err) };
      }
    }));
    return cx.json({ items });
  });

  /** the user's click on 「确认生成」 / 「先试 1 条」: approve these items as edited, at the total the card showed */
  // spending is only the app window's (src/server/window-gate.ts: 只在窗口里确认): the AI's own shell
  // can reach this server and send the client header, but it has no window secret. Pricing, looking, declining and
  // making a card (it waits for this confirm) stay open.
  app.post("/api/generation/:pid/plans/:planId/approve", async (cx) => {
    const gate = windowOnly(cx);
    if (gate) return gate;
    const pid = cx.req.param("pid");
    const body = z.object({ items: z.array(ItemEdit).min(1).max(20), expectTotal: z.number().min(0), allowance: z.number().min(0).max(100_000).optional(), skip: z.array(z.string()).max(20).optional() }).parse(await cx.req.json());
    try {
      const l = await limits();
      const allowance = body.allowance ? Math.min(body.allowance, Math.max(0, l.perDay - l.spentToday)) : undefined;
      const plan = await approve(c, pid, cx.req.param("planId"), { ...body, allowance }, "user", await chatId(pid));
      return cx.json({ plan: await view(c, plan), ...(await state(pid)) });
    } catch (e) {
      return conflict(cx, e);
    }
  });

  app.post("/api/generation/:pid/plans/:planId/decline", async (cx) => {
    const pid = cx.req.param("pid");
    const body = z.object({ items: z.array(z.string()).max(20).optional() }).parse(await cx.req.json().catch(() => ({})));
    return cx.json({ plan: await view(c, await decline(c, pid, cx.req.param("planId"), body.items)), ...(await state(pid)) });
  });

  const planOfTake = async (pid: string, takeId: string) => {
    const plan = (await c.list(pid)).find((p) => p.items.some((i) => i.results.some((t) => t.id === takeId)));
    if (!plan) throw new AppError("generate.server.noVersion");
    return plan;
  };

  /** a failed version again: a new paid task (or a paid one fetched again), so the window's too */
  app.post("/api/generation/:pid/takes/:takeId/retry", async (cx) => {
    const gate = windowOnly(cx);
    if (gate) return gate;
    const pid = cx.req.param("pid");
    const plan = await planOfTake(pid, cx.req.param("takeId"));
    return cx.json({ plan: await view(c, await retry(c, pid, plan.id, cx.req.param("takeId"))), ...(await state(pid)) });
  });

  /** show this version where the item is on the timeline (one undoable change) */
  app.post("/api/generation/:pid/takes/:takeId/use", async (cx) => {
    const pid = cx.req.param("pid");
    const body = z.object({ clipId: z.string().optional() }).parse(await cx.req.json().catch(() => ({})));
    const plan = await planOfTake(pid, cx.req.param("takeId"));
    const r = await useTake(c, pid, cx.req.param("takeId"), { clipId: body.clipId, author: "user" });
    return cx.json({ ...r, plan: await view(c, await c.get(pid, plan.id)) });
  });

  /** 「撤销」 beside a version on the timeline: the clip as it was before it, or the version before (one undoable change) */
  app.post("/api/generation/:pid/takes/:takeId/back", async (cx) => {
    const pid = cx.req.param("pid");
    const r = await takeBack(c, pid, cx.req.param("takeId"), "user");
    return cx.json({ changed: r.changed, plan: await view(c, await c.get(pid, r.planId)) });
  });

  // ---------- version groups: the timeline badge, the media panel, the inspector's 「AI 生成」 and the clip menu ----------

  /** every generated asset of the project → which version of which group it is */
  app.get("/api/generation/:pid/versions", async (cx) => {
    const pid = cx.req.param("pid");
    return cx.json({ versions: versionTags(await c.list(pid), await services.store.get(pid)) });
  });

  /** the group a generated asset belongs to, with the prices of its one-click rerolls */
  app.get("/api/generation/:pid/assets/:assetId/group", async (cx) => {
    const pid = cx.req.param("pid");
    const clipId = cx.req.query("clipId") || undefined;
    const plans = await c.list(pid);
    const p = await services.store.get(pid);
    const hit = versionOf(plans, p, cx.req.param("assetId"));
    if (!hit) return cx.json({ group: null });
    const group = groupView(plans, p, hit.group, clipId);
    const from = group.current ?? hit.takeId;
    const recipe = group.recipes[group.versions.find((v) => v.takeId === from)?.itemId ?? hit.item.id];
    const quote = (change: Parameters<typeof rerollPrice>[3]) => rerollPrice(c, pid, hit.group, change).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
    const [again, final] = await Promise.all([
      quote({ from, mode: "again", takes: 1 }),
      // a draft video can be made again in the final tier from its own first frame
      hit.item.kind === "video" && recipe?.stage !== "final" ? quote({ from, mode: "final", frame: true, takes: 1 }) : Promise.resolve(null),
    ]);
    return cx.json({ group, from, quotes: { again, final }, limits: await limits() });
  });

  /** what a reroll would cost (free; nothing is saved) */
  app.post("/api/generation/:pid/groups/:group/price", async (cx) => {
    const change = RerollChange.parse(await cx.req.json());
    return cx.json(await rerollPrice(c, cx.req.param("pid"), cx.req.param("group"), change));
  });

  /** the user's click on a priced reroll button: made and approved at the price the button showed */
  app.post("/api/generation/:pid/groups/:group/reroll", async (cx) => {
    const gate = windowOnly(cx);
    if (gate) return gate;
    const pid = cx.req.param("pid");
    const body = RerollChange.extend({ expectTotal: z.number().min(0) }).parse(await cx.req.json());
    try {
      const plan = await rerollNow(c, pid, cx.req.param("group"), body, body.expectTotal, await chatId(pid));
      const plans = await c.list(pid);
      return cx.json({ plan: await view(c, plan, plans), group: groupView(plans, await services.store.get(pid), cx.req.param("group"), body.clipId), limits: await limits() });
    } catch (e) {
      if (e instanceof RerollRefused) return cx.json({ error: e.message, code: e.code, credits: e.credits, limits: await limits() }, 409);
      throw e;
    }
  });

  /** 「AI 接着生成」 for the seconds a drag asked for past the end of a clip's file: what it would cost (free; nothing is saved) */
  app.post("/api/generation/:pid/extend/price", async (cx) => {
    const ask = ExtendAsk.safeParse(await cx.req.json().catch(() => null));
    if (!ask.success) throw new AppError("generate.server.extendAsk");
    try {
      return cx.json(await extendPrice(c, cx.req.param("pid"), ask.data));
    } catch (e) {
      return cx.json(failure(cx, e), e instanceof ExtendRefused ? 400 : 502);
    }
  });

  /** …and its card, waiting for the user's confirmation in the dock */
  app.post("/api/generation/:pid/extend", async (cx) => {
    const ask = ExtendAsk.safeParse(await cx.req.json().catch(() => null));
    if (!ask.success) throw new AppError("generate.server.extendAsk");
    try {
      return cx.json({ plan: await view(c, await extendCard(c, cx.req.param("pid"), ask.data)) });
    } catch (e) {
      return cx.json(failure(cx, e), e instanceof ExtendRefused ? 400 : 502);
    }
  });

  app.post("/api/generation/:pid/allowance/stop", async (cx) => {
    stopAllowance(cx.req.param("pid"));
    return cx.json(await state(cx.req.param("pid")));
  });

  /**
   * 「自动确认」 set from the dock's menu, without confirming a card: cards the AI makes later in this conversation are
   * confirmed within it. It lets money be spent, so like a confirmation it is the window's click only; never more than
   * today's limit still allows (none left: nothing is granted).
   */
  app.post("/api/generation/:pid/allowance", async (cx) => {
    const gate = windowOnly(cx);
    if (gate) return gate;
    const pid = cx.req.param("pid");
    const body = z.object({ credits: z.number().positive().max(100_000) }).parse(await cx.req.json());
    const l = await limits();
    const credits = round2(Math.min(body.credits, Math.max(0, l.perDay - l.spentToday)));
    if (credits > 0) grantAllowance(pid, credits, await chatId(pid));
    else stopAllowance(pid);
    return cx.json(await state(pid));
  });

  /** a still the card sends (first / last frame, reference) */
  app.get("/api/generation/:pid/frames/:name", (cx) => {
    const path = framePath(cx.req.param("pid"), cx.req.param("name"));
    return path ? sendFile(cx, path) : cx.json({ error: "not found" }, 404);
  });
}
