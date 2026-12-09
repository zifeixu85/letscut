import { t } from "../../core/i18n/index.ts";
import type { ProviderCard, VoiceInfo, VoiceProviderId } from "./api.ts";
import { GROUP_ABROAD, GROUP_PRICE_PREFIX, TAG_CLONED } from "../../core/voice-markers.ts";

/** How the voice library is laid out: services in a fixed order, the platform's voices under their models. */

export interface VoiceSection {
  key: string;
  provider: VoiceProviderId;
  title: string;
  /** what reading with these voices costs, and where the text goes */
  note: string;
  voices: VoiceInfo[];
}

const ORDER: VoiceProviderId[] = ["app", "platform", "macos"];

const noteOf = (id: VoiceProviderId): string => t(id === "macos" ? "voices.noteMacos" : id === "app" ? "voices.noteApp" : "voices.notePlatform");

/** Sections for a picker or the library: 我的声音, then the platform's models (cloned voices first), then the Mac. */
export function sections(providers: readonly ProviderCard[], voices: Partial<Record<VoiceProviderId, VoiceInfo[]>>): VoiceSection[] {
  const out: VoiceSection[] = [];
  for (const id of ORDER) {
    const card = providers.find((p) => p.id === id);
    const list = voices[id];
    if (!card || !list?.length) continue;
    if (id !== "platform") {
      out.push({ key: id, provider: id, title: id === "macos" ? t("voices.macVoices") : card.name, note: noteOf(id), voices: list });
      continue;
    }
    const by = new Map<string, VoiceInfo[]>();
    for (const v of list) by.set(v.group ?? card.name, [...(by.get(v.group ?? card.name) ?? []), v]);
    const groups = [...by].sort(([, a], [, b]) => Number(Boolean(b[0]?.cloned)) - Number(Boolean(a[0]?.cloned)));
    for (const [group, vs] of groups) {
      // "我复刻的声音 · ElevenLabs v3 · 约 300 积分/万字 · 境外": the name, then the price and where it is
      const parts = group.split(" · ");
      const price = parts.find((x) => x.startsWith(GROUP_PRICE_PREFIX)) ?? t("voices.priceDefault");
      const abroad = vs.some((v) => v.abroad) || parts.includes(GROUP_ABROAD);
      out.push({ key: `platform:${group}`, provider: "platform", title: parts.filter((x) => x !== price && x !== GROUP_ABROAD).join(" · "), note: t("voices.platformNote", { price, abroad }), voices: vs });
    }
  }
  return out;
}

/** "Lily · 女声 · 复刻" */
export function voiceLabel(v: VoiceInfo): string {
  return [v.name, v.gender ? t(v.gender === "female" ? "voices.female" : "voices.male") : "", v.cloned && !v.tags.includes(TAG_CLONED) ? t("voices.cloned") : "", ...v.tags.slice(0, 2)].filter(Boolean).join(" · ");
}

/** Does the voice match what was typed in the search box (name, tags, model)? */
export function matches(v: VoiceInfo, search: string): boolean {
  const s = search.trim().toLowerCase();
  if (!s) return true;
  return [v.name, v.id, v.group ?? "", v.locale, ...v.tags].some((x) => x.toLowerCase().includes(s));
}

/** The default voices with one language's set (or taken out, when `id` is undefined), as a new map. */
export function withDefault(defaults: Readonly<Record<string, string>> | undefined, lang: string, id: string | undefined): Record<string, string> {
  const { [lang]: _was, ...rest } = defaults ?? {};
  return id ? { ...rest, [lang]: id } : rest;
}
