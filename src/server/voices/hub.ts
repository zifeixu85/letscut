import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { FFMPEG, mediaKind, probe } from "../media.ts";
import { run } from "../process.ts";
import { recordUsage } from "../usage.ts";
import { appVoice } from "./app.ts";
import { atomicJson, canonical } from "./files.ts";
import { speakLine, voiceEntry } from "./lines.ts";
import { macosProvider } from "./macos.ts";
import { platformVoice } from "./platform.ts";
import { Recordings } from "./recordings.ts";
import { baseLang, CONSENT_TEXT, MaybeCharged, type Charge, type CloneVendor, type VoiceInfo, type VoiceProvider, type VoiceProviderId } from "./types.ts";
import { AppError } from "../base/app-error.ts";

/**
 * The voice hub (配音中心): every voiceover service, their voices, 我的录音 and cloning
 * in one place, shared by all workbenches. Data in `dir`: recordings/, cloned-voices.json (with each clone's consent)
 * and lines/ (lines already read, so nothing is paid for twice). A paid listen or a clone belongs to no video: it goes
 * in `ledger` (the app's: DATA_ROOT).
 */

/** What the user confirms before a voice is cloned; stored with the cloned voice. */
export const Consent = z.object({
  /** whose voice it is */
  owner: z.string().min(1).max(80),
  /** "self" = my own voice; "authorized" = I have the owner's written permission */
  relation: z.enum(["self", "authorized"]),
  agreed: z.literal(true),
});
export type Consent = z.infer<typeof Consent>;

export { CONSENT_TEXT };

export interface ClonedVoice extends VoiceInfo {
  owner: string;
  relation: Consent["relation"];
  consentAt: string;
  statement: string;
  sample: string;
  /** what its clone was charged under, when it cost anything */
  ref?: string;
}

/** A voice as a workbench keeps it: which service, which voice. */
export interface VoiceChoice { provider: string; voiceId: string; name?: string }

/** Services 多语言台 once called with keys typed in there; they are reached through 平台 now. */
const RETIRED: Record<string, string> = { elevenlabs: "ElevenLabs", minimax: "MiniMax", volcengine: "火山引擎", azure: "Azure" };

/** Longest recording sent for cloning (the services want 10 seconds to 5 minutes). */
const CLONE_SECONDS = 300;

export class Voices {
  readonly providers: Partial<Record<VoiceProviderId, VoiceProvider>>;
  /** 我的录音: takes kept on this Mac to clone from */
  readonly recordings: Recordings;
  private voiceCache = new Map<string, { at: number; voices: VoiceInfo[] }>();

  constructor(readonly dir: string, providers: Partial<Record<VoiceProviderId, VoiceProvider>> = {}, readonly ledger = dir) {
    this.providers = { macos: macosProvider, app: appVoice(), platform: platformVoice(), ...providers };
    this.recordings = new Recordings(join(dir, "recordings"));
  }

  /** Forget listed voices (after a clone was made or removed elsewhere). */
  forgetVoices(id: string): void {
    this.voiceCache.delete(id);
  }

  /** A provider can be used: it runs here, or what it depends on (the platform, the toolkit) is ready. */
  async ready(p: VoiceProvider): Promise<boolean> {
    if (p.status) return (await p.status().catch(() => ({ ready: false }))).ready;
    return p.local;
  }

  provider(id: string): VoiceProvider {
    const p = this.providers[id as VoiceProviderId];
    if (p) return p;
    const retired = RETIRED[id];
    if (retired) throw new AppError("voices.server.retired", { name: retired });
    throw new AppError("voices.server.noService", { id }, { status: 404 });
  }

  /** Does speaking with this voice cost money (平台配音's credits, 我的声音's account)? The Mac's voices are free. */
  costs(ref: Pick<VoiceChoice, "provider">): boolean {
    return this.providers[ref.provider as VoiceProviderId]?.local === false;
  }

  get cacheDir() { return join(this.dir, "lines"); }
  private get clonedFile() { return join(this.dir, "cloned-voices.json"); }
  private get retiredFile() { return join(this.dir, "retired-clones.json"); }

  /** The refs of paid clones since deleted (`CloneInput.retired`). */
  private async retired(): Promise<string[]> {
    return existsSync(this.retiredFile) ? (JSON.parse(await readFile(this.retiredFile, "utf8")) as string[]) : [];
  }

  async cloned(): Promise<ClonedVoice[]> {
    return existsSync(this.clonedFile) ? (JSON.parse(await readFile(this.clonedFile, "utf8")) as ClonedVoice[]) : [];
  }

  /** Provider cards for the page. */
  async catalog() {
    return Promise.all(Object.values(this.providers).map(async (p) => {
      const st = p.status ? await p.status().catch((e: unknown) => ({ ready: false, detail: e instanceof Error ? e.message : String(e) })) : undefined;
      // a service that is not ready clones nothing (and is not asked)
      const cloning = !p.canClone ? p.cloning ?? null : st?.ready === false ? null : await p.canClone().catch(() => null);
      return { id: p.id, name: p.name, vendor: p.vendor, local: p.local, blurb: p.blurb, cloning, configured: st ? st.ready : p.local, detail: st?.detail ?? null };
    }));
  }

  /** The services a provider clones with, for the clone form alone: every voice picker waits for `catalog`, and this asks the service. */
  async cloneVendors(providerId: string): Promise<CloneVendor[]> {
    return (await this.provider(providerId).cloneVendors?.()) ?? [];
  }

  /** Voices of a provider, filtered to those that can speak `lang` (multilingual voices always qualify). */
  async voices(providerId: string, lang?: string, fresh = false): Promise<VoiceInfo[]> {
    const p = this.provider(providerId);
    let list = !fresh ? this.voiceCache.get(p.id) : undefined;
    if (!list || Date.now() - list.at > 10 * 60_000) {
      const own = (await this.cloned()).filter((v) => v.provider === p.id);
      const remote = (await this.ready(p)) ? await p.voices() : [];
      // a voice cloned here keeps its consent from the record; what the service says now (group, abroad, languages)
      // wins over what was true when it was cloned
      const merged = [...own.map((o) => ({ ...o, ...remote.find((v) => v.id === o.id) })), ...remote.filter((v) => !own.some((o) => o.id === v.id))];
      list = { at: Date.now(), voices: merged };
      this.voiceCache.set(p.id, list);
    }
    if (!lang) return list.voices;
    const base = baseLang(lang);
    const exact = list.voices.filter((v) => v.locale === lang);
    const sameLang = list.voices.filter((v) => v.locale !== lang && v.locale !== "multi" && baseLang(v.locale) === base);
    const multi = list.voices.filter((v) => v.locale === "multi" && (!v.speaks || v.speaks.includes(base)));
    return [...exact, ...sameLang, ...multi];
  }

  /** A sensible default voice for a language: the best installed Mac voice of that language, if any. */
  async defaultVoice(lang: string): Promise<{ provider: "macos"; voiceId: string; name: string } | null> {
    const v = (await this.voices("macos", lang))[0];
    return v ? { provider: "macos", voiceId: v.id, name: v.name } : null;
  }

  /** Read `text` (at most 300 characters) with a voice, for listening before choosing it. Returns the cached WAV. */
  async preview(ref: VoiceChoice, lang: string, text: string): Promise<string> {
    const said = text.trim().slice(0, 300);
    if (!said) throw new AppError("voices.server.writeLine");
    const onCharge = async (c: Charge) => this.note(c, await this.voiceName(ref), "配音中心试听");
    return (await speakLine(this.provider(ref.provider), ref.voiceId, lang, said, this.cacheDir, undefined, { onCharge })).file;
  }

  /** The name a voice is shown by; a default voice comes from settings as an id only. */
  async voiceName(ref: VoiceChoice): Promise<string> {
    return ref.name ?? (await this.voices(ref.provider).catch(() => [])).find((v) => v.id === ref.voiceId)?.name ?? ref.voiceId;
  }

  /** A ledger write never fails what was already paid for. */
  private async note(charge: Charge, voiceName: string, label: string): Promise<void> {
    try {
      await mkdir(this.ledger, { recursive: true });
      await recordUsage(this.ledger, voiceEntry(charge, voiceName, label));
    } catch (e) {
      console.error("voice cost not recorded", e);
    }
  }

  /** Clone a voice from a recording, only with the owner's consent; the consent is kept with the voice. */
  async clone(providerId: string, input: { vendor?: string; name: string; samplePath: string; lang: string; consent: unknown }): Promise<ClonedVoice> {
    const consent = Consent.safeParse(input.consent);
    if (!consent.success) throw new AppError("voices.server.consent");
    const p = this.provider(providerId);
    if (!p.clone) throw new AppError("voices.server.cannotClone", { service: p.name });
    // a voice stays with the service that made it, and a clone can cost money: this is never chosen for the user
    if (!input.vendor) throw new AppError("voices.server.pickCloner");
    // only a real recording the user picked: an absolute path to an audio (or video) file that has sound
    const path = await canonical(input.samplePath);
    const kind = mediaKind(path);
    if (kind !== "audio" && kind !== "video") throw new AppError("voices.server.recordingOnly");
    const s = await stat(path);
    if (!s.isFile() || s.size < 10_000) throw new AppError("voices.server.tooShort");
    if (s.size > 20 * 1024 ** 2) throw new AppError("voices.server.over20", { status: 413 });
    if (!(await probe(path)).hasAudio) throw new AppError("voices.server.noSound");
    const label = `复刻声音：${input.name}`;
    const { charge, ...voice } = await p.clone({ vendor: input.vendor, name: input.name, sample: await cloneSample(path), sampleName: "sample.wav", lang: input.lang, consent: { owner: consent.data.owner, relation: consent.data.relation, statement: CONSENT_TEXT }, retired: await this.retired() }).catch(async (e: unknown) => {
      if (e instanceof MaybeCharged) await this.note(e.charge, input.name, label);
      throw e;
    });
    if (charge) await this.note(charge, voice.name, label);
    const record: ClonedVoice = { ...voice, owner: consent.data.owner, relation: consent.data.relation, consentAt: new Date().toISOString(), statement: CONSENT_TEXT, sample: path, ...(charge ? { ref: charge.ref } : {}) };
    await atomicJson(this.clonedFile, [...(await this.cloned()).filter((v) => !(v.provider === p.id && v.id === voice.id)), record]);
    this.voiceCache.delete(p.id);
    return record;
  }

  /** Delete a cloned voice, at the service too (all its model entries: the platform lists it once per model). */
  async removeCloned(providerId: string, voiceId: string): Promise<void> {
    const p = this.provider(providerId);
    await p.removeVoice?.(voiceId);
    const same = (id: string) => id === voiceId || (id.includes("::") && voiceId.includes("::") && id.split("::")[1] === voiceId.split("::")[1]);
    const all = await this.cloned();
    const gone = all.filter((v) => v.provider === p.id && same(v.id));
    const refs = gone.flatMap((v) => (v.ref ? [v.ref] : []));
    if (refs.length) await atomicJson(this.retiredFile, [...(await this.retired()), ...refs]);
    await atomicJson(this.clonedFile, all.filter((v) => !gone.includes(v)));
    this.voiceCache.delete(p.id);
  }
}

/** The recording as a mono wav of at most five minutes, whatever the user picked (a video, m4a, a long take). */
async function cloneSample(path: string): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), "aicut-clone-"));
  try {
    const out = join(dir, "sample.wav");
    await run(FFMPEG, ["-y", "-v", "error", "-i", path, "-vn", "-t", String(CLONE_SECONDS), "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
