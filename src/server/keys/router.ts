import { usdToUnits } from "../../core/keys/units.ts";
import { KEYCHAIN_UNREADABLE, readVendorKeyStatus } from "./store.ts";
import { addTask, findByRef, findTask } from "./tasks.ts";
import { VendorError, vendorError, type AdapterContext, type CatalogEntry, type GenKindHere, type VendorAdapter, type VendorId } from "./types.ts";
import { VENDORS } from "./vendors/index.ts";

/**
 * The platform's protocol (ai-platform docs/接入协议.md), answered on this Mac with the user's own keys (docs/keys.md).
 * src/server/generate/client.ts sends every cloud request here instead of to the platform when the source is "keys",
 * so the generation cards, voices and talking photos need no second code path. Prices come back in the app's unit
 * (US$ × CREDITS_PER_USD); the editor shows them as 「约 $…」.
 *
 * Only what the app calls is answered: models, estimates, generations and their tasks for image / video / music /
 * talking, speech, and voices. Anything else is `not_supported`.
 */

const KIND_OF_PATH: Record<string, GenKindHere> = { videos: "video", images: "image", music: "music", talking: "talking" };
const NO_KEYS = "还没有填服务商的 Key：在「设置 › 我的 Key」里填一家，费用由服务商直接向你收";

interface Configured { adapter: VendorAdapter; ctx: AdapterContext }

/** The services that have a key here, in the order 「我的 Key」 lists them, and those whose key the Keychain did not give this time. */
async function keyed(fetchImpl: typeof fetch = fetch): Promise<{ ready: Configured[]; unreadable: VendorAdapter[] }> {
  const ready: Configured[] = [];
  const unreadable: VendorAdapter[] = [];
  for (const adapter of Object.values(VENDORS)) {
    const r = await readVendorKeyStatus(adapter.id);
    if ("key" in r) ready.push({ adapter, ctx: { key: r.key, fetch: fetchImpl } });
    else if ("unreadable" in r) unreadable.push(adapter);
  }
  return { ready, unreadable };
}

export async function configured(fetchImpl: typeof fetch = fetch): Promise<Configured[]> {
  return (await keyed(fetchImpl)).ready;
}

/** A Keychain that did not answer: the key may be there, so never 「no key」. */
const unreadableError = (who: readonly VendorAdapter[]) =>
  new VendorError(`${KEYCHAIN_UNREADABLE}（读不到 ${who.map((a) => a.name).join("、")} 的 Key）`, "key_unreadable", 503);

/**
 * Whether any service has a key here (the private build falls back to own keys only then; docs/keys.md). A key the Keychain
 * did not give this time still counts: it is there, and the request then says the Keychain did not answer.
 */
export const hasOwnKeys = async (): Promise<boolean> => { const k = await keyed(); return k.ready.length + k.unreadable.length > 0; };

const catalogOf = (c: Configured): CatalogEntry[] => c.adapter.catalog(c.ctx.key.region);

/** Which configured service offers a model. */
async function owner(model: unknown, kind?: CatalogEntry["kind"]): Promise<Configured & { entry: CatalogEntry }> {
  const { ready: all, unreadable } = await keyed();
  if (!all.length) throw unreadable.length ? unreadableError(unreadable) : new VendorError(NO_KEYS, "no_key", 401);
  const key = typeof model === "string" ? model : "";
  for (const c of all) {
    const entry = catalogOf(c).find((e) => (e.key === key || (!key || key === kind) && e.kind === kind) && (!kind || e.kind === kind));
    if (entry) return { ...c, entry };
  }
  // the service that offers it may be one whose key the Keychain did not give this time
  const maybe = unreadable.filter((a) => a.catalog().some((e) => e.key === key || (!kind || e.kind === kind)));
  if (maybe.length) throw unreadableError(maybe);
  throw vendorError("errors.keysNoVendor", "model_not_allowed", 403, kind ? { kind } : undefined);
}

function listModels(all: Configured[]): Record<string, unknown> {
  const models = all.flatMap(catalogOf);
  const kinds = [...new Set(models.map((m) => m.kind))];
  const defaults = Object.fromEntries(kinds.map((k) => [k, models.find((m) => m.kind === k)!.key]));
  return { choice: true, defaults, models, data: kinds.map((k) => ({ id: k, kind: k, label: k })) };
}

const units = (usd: number) => usdToUnits(Math.max(0, usd));

async function estimate(kind: GenKindHere, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const o = await owner(body.model, kind);
  const usd = o.adapter.estimate?.(kind, { ...body, model: o.entry.key });
  if (usd === null || usd === undefined) throw vendorError("errors.keysNoPrice", "no_price");
  return { model: o.entry.key, credits: units(usd), ...(o.entry.typical_seconds ? { typical_seconds: o.entry.typical_seconds } : {}), cross_border: o.entry.cross_border ?? true };
}

async function generate(kind: GenKindHere, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ref = typeof body.client_ref === "string" ? body.client_ref : undefined;
  const again = ref ? await findByRef(ref) : undefined;
  if (again) return { id: again.id, status: "queued" };
  const o = await owner(body.model, kind);
  if (!o.adapter.create) throw vendorError("errors.keysCannotCreate", "not_supported", 0, { vendor: o.adapter.name });
  const usd = o.adapter.estimate?.(kind, { ...body, model: o.entry.key }) ?? 0;
  const max = typeof body.max_credits === "number" ? body.max_credits : undefined;
  if (max !== undefined && units(usd) > max + 0.01) throw vendorError("errors.keysPriceMoved", "over_budget", 409, { now: units(usd) });
  const made = await o.adapter.create(kind, { ...body, model: o.entry.key }, o.ctx);
  const t = await addTask({ vendor: o.adapter.id, kind, vendorTask: made.taskId, model: o.entry.key, units: units(usd), ...(ref ? { ref } : {}) });
  return { id: t.id, status: "queued" };
}

async function task(id: string): Promise<Record<string, unknown>> {
  const t = await findTask(id);
  if (!t) throw vendorError("errors.keysTaskGone", "task_not_found", 404);
  const adapter = VENDORS[t.vendor as VendorId];
  const read = adapter ? await readVendorKeyStatus(adapter.id) : { missing: true as const };
  if (adapter && "unreadable" in read) throw unreadableError([adapter]);
  if (!adapter?.status || !("key" in read)) throw vendorError("errors.keysKeyDeleted", "no_key", 401, { vendor: adapter?.name ?? t.vendor });
  const s = await adapter.status(t.kind, t.vendorTask, { key: read.key, fetch });
  const urls = (s.urls ?? []).map((url) => ({ url }));
  const results = t.kind === "image" ? { images: urls }
    : t.kind === "music" ? { audios: urls.map((u, i) => ({ ...u, ...(s.songs?.[i] ?? {}) })) }
      : { videos: urls };
  return {
    id, status: s.status, ...(s.progress !== undefined ? { progress: s.progress } : {}),
    ...(s.status === "succeeded" ? { ...results, billing: { credits: t.units, model: t.model } } : {}),
    ...(s.status === "failed" ? { error: s.error ?? `${adapter.name} 说生成失败了` } : {}),
  };
}

async function speech(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const o = await owner(body.model, "speech");
  if (!o.adapter.speech) throw vendorError("errors.keysCannotSpeak", "not_supported", 0, { vendor: o.adapter.name });
  const r = await o.adapter.speech({ ...body, model: o.entry.key }, o.ctx);
  return { audio: r.audio.toString("base64"), format: r.format, billing: { credits: units(r.usd), model: o.entry.key } };
}

async function voices(model: string): Promise<Record<string, unknown>> {
  const o = await owner(model, "speech");
  return { voices: o.adapter.voices ? await o.adapter.voices(o.entry.key, o.ctx) : [] };
}

async function clone(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (body.consent !== true) throw vendorError("errors.keysConsent", "consent_required", 400);
  const o = await owner(body.model, "speech");
  if (!o.adapter.clone) throw vendorError("errors.keysCannotClone", "not_supported", 0, { vendor: o.adapter.name });
  const r = await o.adapter.clone({ ...body, model: o.entry.key }, o.ctx);
  return { id: r.id, name: r.name, model: r.model, billing: { credits: units(r.usd) } };
}

async function removeVoice(id: string): Promise<Record<string, unknown>> {
  for (const c of await configured()) {
    if (!c.adapter.deleteVoice) continue;
    try {
      const r = await c.adapter.deleteVoice(id, c.ctx);
      return { ok: true, ...(r?.warning ? { warning: r.warning } : {}) };
    } catch (e) {
      if (!(e instanceof VendorError && e.code === "voice_not_found")) throw e;
    }
  }
  throw vendorError("errors.keysVoiceGone", "voice_not_found", 404);
}

/** One request in the platform's shape, answered with the user's own keys. */
export async function keysCall<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const url = new URL(path, "http://own-keys.invalid");
  const b = (body ?? {}) as Record<string, unknown>;
  const parts = url.pathname.split("/").filter(Boolean);
  if (method === "GET" && url.pathname === "/v1/models") {
    const all = await configured();
    return listModels(all) as T;
  }
  if (parts[0] === "v1" && KIND_OF_PATH[parts[1] ?? ""]) {
    const kind = KIND_OF_PATH[parts[1]!]!;
    if (method === "POST" && parts[2] === "estimate") return (await estimate(kind, b)) as T;
    if (method === "POST" && parts[2] === "generations" && parts.length === 3) return (await generate(kind, b)) as T;
    if (method === "GET" && parts[2] === "generations" && parts[3]) return (await task(decodeURIComponent(parts[3]))) as T;
  }
  if (url.pathname === "/v1/audio/speech" && method === "POST") return (await speech(b)) as T;
  if (url.pathname === "/v1/audio/voices" && method === "GET") return (await voices(url.searchParams.get("model") ?? "")) as T;
  if (url.pathname === "/v1/audio/voices" && method === "POST") return (await clone(b)) as T;
  if (parts[0] === "v1" && parts[1] === "audio" && parts[2] === "voices" && parts[3] && method === "DELETE") return (await removeVoice(decodeURIComponent(parts[3]))) as T;
  throw vendorError("errors.keysNotOwnKey", "not_supported", 404);
}
