import { readUsage } from "../usage.ts";
import type { GenerationCenter } from "./center.ts";

/**
 * Paid AI voiceovers for the generation dock: what create_voiceover recorded
 * — its cost (yuan from the voice service, credits when voiced through the platform),
 * asset and conversation turn — as one row per turn (a voiceover made outside a turn, from the 「AI 配音」
 * panel, is a row of its own). Only voiceovers still in the project and not read from a card; newest first.
 */

export interface VoiceoverGroup {
  /** the turn, or the asset when it was made outside one */
  id: string;
  /** when its last voiceover was made */
  at: string;
  count: number;
  yuan: number;
  /** voiced through 平台 (配音中心): billed in credits */
  credits: number;
  /** the voices it was read in, each once ("": an older record without the name, when only 我的声音 cost money) */
  voices: string[];
  assetIds: string[];
  /** the start of its first voiceover's words */
  label: string;
}

export async function voiceoverGroups(c: GenerationCenter, projectId: string): Promise<VoiceoverGroup[]> {
  const [entries, p, plans] = await Promise.all([readUsage(c.services.store.projectDir(projectId)), c.services.store.get(projectId), c.list(projectId)]);
  // lines read from a card are that card's row already (voice-card.ts)
  const carded = new Set(plans.flatMap((plan) => plan.items.filter((i) => i.kind === "voice").flatMap((i) => i.results.map((t) => t.assetId))));
  const kept = new Set(p.assets.map((a) => a.id).filter((id) => !carded.has(id)));
  const groups = new Map<string, VoiceoverGroup>();
  for (const e of entries) {
    const assetId = e.kind === "voice" && e.ref?.startsWith("asset:") ? e.ref.slice("asset:".length) : null;
    if (!assetId || !kept.has(assetId)) continue;
    const id = e.turnId ?? e.ref!;
    const g = groups.get(id) ?? { id, at: e.at, count: 0, yuan: 0, credits: 0, voices: [], assetIds: [], label: e.label ?? "" };
    const voice = e.voiceName ?? "";
    groups.set(id, {
      ...g, at: e.at > g.at ? e.at : g.at, count: g.count + 1, assetIds: [...g.assetIds, assetId], voices: g.voices.includes(voice) ? g.voices : [...g.voices, voice],
      yuan: Math.round((g.yuan + (e.yuan ?? 0)) * 100) / 100, credits: Math.round((g.credits + (e.credits ?? 0)) * 100) / 100,
    });
  }
  return [...groups.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 20);
}
