import { useEffect, useState } from "react";
import { vapi, type ProviderCard, type VoiceInfo, type VoiceProviderId } from "./api.ts";

/**
 * Every voice of every ready service, for a language (or all languages): shared by the pickers on a page, so
 * opening five of them asks the server once. A clone, a deletion or 「重新读取」 forgets it everywhere.
 */

export interface Library {
  /** the services, ready or not (null while loading) */
  providers: ProviderCard[] | null;
  voices: Partial<Record<VoiceProviderId, VoiceInfo[]>>;
  /** a service whose voices could not be read, and why */
  errors: Partial<Record<VoiceProviderId, string>>;
  loading: boolean;
}

let providersJob: Promise<ProviderCard[]> | null = null;
const lists = new Map<string, Promise<VoiceInfo[]>>();
/** services to read past the server's 10-minute list cache next time */
let fresh = new Set<VoiceProviderId>();
const listeners = new Set<() => void>();

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Read the services and voices again on every page that shows them (`fresh`: past the server's cache too). */
export function forgetVoices(readFresh = false): void {
  providersJob = null;
  lists.clear();
  if (readFresh) fresh = new Set(["macos", "app", "platform"]);
  listeners.forEach((f) => f());
}

function listOf(provider: VoiceProviderId, lang: string | undefined): Promise<VoiceInfo[]> {
  const key = `${provider}|${lang ?? ""}`;
  let job = lists.get(key);
  if (!job) {
    job = vapi.list(provider, lang, fresh.delete(provider));
    lists.set(key, job);
    job.catch(() => lists.delete(key));
  }
  return job;
}

/** Read the services, then each ready service's voices, telling `show` as each arrives (a slow service waits alone). */
async function load(lang: string | undefined, show: (next: (l: Library) => Library) => void): Promise<void> {
  providersJob ??= vapi.providers();
  let providers: ProviderCard[];
  try {
    providers = await providersJob;
  } catch (e) {
    providersJob = null;
    show(() => ({ providers: [], voices: {}, errors: { macos: message(e) }, loading: false }));
    return;
  }
  show(() => ({ providers, voices: {}, errors: {}, loading: true }));
  await Promise.all(providers.filter((p) => p.configured).map(async (p) => {
    try {
      const voices = await listOf(p.id, lang);
      show((l) => ({ ...l, voices: { ...l.voices, [p.id]: voices } }));
    } catch (e) {
      show((l) => ({ ...l, errors: { ...l.errors, [p.id]: message(e) } }));
    }
  }));
  show((l) => ({ ...l, loading: false }));
}

export function useVoiceLibrary(lang?: string): Library {
  const [lib, setLib] = useState<Library>({ providers: null, voices: {}, errors: {}, loading: true });
  const [round, setRound] = useState(0);
  useEffect(() => {
    const again = () => setRound((n) => n + 1);
    listeners.add(again);
    return () => { listeners.delete(again); };
  }, []);
  useEffect(() => {
    let alive = true;
    setLib((l) => ({ ...l, loading: true }));
    void load(lang, (next) => { if (alive) setLib(next); });
    return () => { alive = false; };
  }, [lang, round]);
  return lib;
}

/** The voice with this hub id, wherever it is listed. */
export const findVoice = (lib: Library, provider: string, voiceId: string): VoiceInfo | undefined =>
  lib.voices[provider as VoiceProviderId]?.find((v) => v.id === voiceId);
