import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { planStatus, type GenPlan } from "../../core/generate/plan.ts";
import type { Services } from "../services.ts";
import { writeAtomic } from "../base/json-file.ts";

/**
 * Where generation cards live: <project>/generations.json (the cards, what the user approved, every version's
 * platform task id — so a restarted server picks up where it was). One writer per project at a time; every change
 * is announced as a "plan" event (waiting tools, and the card through the editor's job updates).
 */

/** What generation needs from the chat (src/server/agent.ts, AgentHub). */
export interface GenerationHub {
  /** attach a card to the reply of this turn; false when no in-app turn asked (Codex plugin) */
  attach(projectId: string, patch: Record<string, unknown>, turnId?: string): boolean;
  /** the project's current conversation (its id changes when the user starts a new one) */
  history(projectId: string): Promise<{ id?: string }>;
}

const FILE = "generations.json";
/** finished cards kept for the record; a card still waiting or making something is never dropped */
const KEEP_FINISHED = 150;
/** cards waiting for the user at once (a looping AI cannot bury the ones that matter) */
export const MAX_WAITING = 30;

interface PlansFile { plans: GenPlan[] }

export class GenerationCenter extends EventEmitter {
  hub: GenerationHub | null = null;
  private locks = new Map<string, Promise<unknown>>();
  /** the server resumed its unfinished versions (once per process) */
  resumed = false;

  constructor(readonly services: Services) {
    super();
    this.setMaxListeners(100);
  }

  private file(projectId: string) {
    return join(this.services.store.projectDir(projectId), FILE);
  }

  private async read(projectId: string): Promise<PlansFile> {
    const f = this.file(projectId);
    if (!existsSync(f)) return { plans: [] };
    const text = await readFile(f, "utf8");
    try { return JSON.parse(text) as PlansFile; } catch {
      // never written over: kept aside for whoever looks into it, and the project starts a new list
      const aside = f.replace(/\.json$/, `.unreadable-${Date.now()}.json`);
      await rename(f, aside);
      process.stderr.write(`生成卡记录读不出来，已改名保留：${aside}\n`);
      return { plans: [] };
    }
  }

  /** Run `fn` with the project's cards; with write=true the result is saved before the next one runs. */
  private serial<T>(projectId: string, fn: (doc: PlansFile) => T | Promise<T>, write: boolean): Promise<T> {
    const before = this.locks.get(projectId) ?? Promise.resolve();
    const next = before.then(async () => {
      const doc = await this.read(projectId);
      const out = await fn(doc);
      if (write) {
        const f = this.file(projectId);
        let finished = 0;
        const kept = doc.plans.filter((p) => !["done", "declined"].includes(planStatus(p)) || ++finished <= KEEP_FINISHED);
        await writeAtomic(f, JSON.stringify({ plans: kept }, null, 1));
      }
      return out;
    });
    // the lock only orders the writes: whoever awaits `next` gets its error
    this.locks.set(projectId, next.catch(() => {}));
    return next;
  }

  async list(projectId: string): Promise<GenPlan[]> {
    return this.serial(projectId, (d) => d.plans, false);
  }

  async get(projectId: string, planId: string): Promise<GenPlan> {
    const plan = (await this.list(projectId)).find((p) => p.id === planId);
    if (!plan) throw new Error("找不到这张生成卡");
    return plan;
  }

  async create(plan: GenPlan): Promise<GenPlan> {
    await this.serial(plan.projectId, (d) => { d.plans.unshift(plan); }, true);
    this.emit("plan", plan);
    return plan;
  }

  /** Drop a card nothing was approved on (a reroll whose one-click approval was refused leaves no card behind). */
  async discard(projectId: string, planId: string): Promise<void> {
    await this.serial(projectId, (d) => { d.plans = d.plans.filter((p) => p.id !== planId || p.approvals.length > 0); }, true);
  }

  /** Change one card; `fn` may throw to leave it unchanged. */
  async update<T = void>(projectId: string, planId: string, fn: (plan: GenPlan) => T | Promise<T>): Promise<{ plan: GenPlan; out: T }> {
    const r = await this.serial(projectId, async (d) => {
      const plan = d.plans.find((p) => p.id === planId);
      if (!plan) throw new Error("找不到这张生成卡");
      const copy = structuredClone(plan);
      const out = await fn(copy);
      d.plans[d.plans.indexOf(plan)] = copy;
      return { plan: copy, out };
    }, true);
    this.emit("plan", r.plan);
    return r;
  }

  /** Resolve once `done(plan)` holds, or with the card as it stands after `ms`. */
  waitFor(projectId: string, planId: string, done: (plan: GenPlan) => boolean, ms: number): Promise<GenPlan> {
    return new Promise((resolve, reject) => {
      const finish = (plan: GenPlan) => { clearTimeout(timer); this.off("plan", onPlan); resolve(plan); };
      const onPlan = (plan: GenPlan) => { if (plan.id === planId && done(plan)) finish(plan); };
      const timer = setTimeout(() => { this.off("plan", onPlan); this.get(projectId, planId).then(resolve, reject); }, ms);
      this.on("plan", onPlan);
      this.get(projectId, planId).then((plan) => { if (done(plan)) finish(plan); }, (e) => { clearTimeout(timer); this.off("plan", onPlan); reject(e); });
    });
  }
}

const centers = new WeakMap<Services, GenerationCenter>();

/** The generation center of this server (one per Services: tests make several). */
export function centerFor(services: Services): GenerationCenter {
  let c = centers.get(services);
  if (!c) { c = new GenerationCenter(services); centers.set(services, c); }
  return c;
}
