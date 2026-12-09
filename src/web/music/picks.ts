import type { PlanView } from "../generate/api.ts";

/** One finished song of a card's music item (src/web/music/MusicPick.tsx). */
export interface MusicSong {
  takeId: string;
  /** 「第 n 首」: the version number in the item's group */
  n: number;
  assetId: string;
  /** microseconds */
  duration?: number;
  bpm?: number;
  vocals?: boolean | null;
  /** on the music track now */
  on: boolean;
}

export interface MusicPickGroup {
  itemId: string;
  label: string;
  /** 「用这首」 can put a song on the track: a version of the item is there, or the card said where it goes */
  canUse: boolean;
  /** what is on the track is a version from another card (a reroll), not one of these */
  elsewhere: boolean;
  songs: MusicSong[];
}

/**
 * The songs a card's music items gave, in version order (one Suno request gives two for one price), which one is on
 * the music track and whether another one can be put there. An item still waiting, declined or with nothing finished
 * yet has none.
 */
export function musicPicks(plan: Pick<PlanView, "items">): MusicPickGroup[] {
  return plan.items.flatMap((item): MusicPickGroup[] => {
    if (item.kind !== "music") return [];
    const on = new Set(item.placed.map((x) => x.takeId));
    const songs = item.results
      .filter((t) => t.status === "done" && t.assetId)
      .sort((a, b) => a.n - b.n)
      .map((t): MusicSong => ({
        takeId: t.id, n: t.n, assetId: t.assetId!, on: on.has(t.id),
        ...(t.music?.seconds ? { duration: Math.round(t.music.seconds * 1e6) } : {}),
        ...(t.music?.bpm ? { bpm: t.music.bpm } : {}),
        ...(t.music?.vocals !== undefined ? { vocals: t.music.vocals } : {}),
      }));
    if (!songs.length) return [];
    return [{ itemId: item.id, label: item.label, canUse: item.placed.length > 0 || Boolean(item.place), elsewhere: item.placed.length > 0 && !songs.some((s) => s.on), songs }];
  });
}

/**
 * A few words above the songs, only where the rows alone would puzzle (the card's words stay few): none of them
 * is on the track, or there is nowhere to put one. When one is on, 「正在用」 and 「用这首」 say it all; what 「用这首」
 * does is in its tooltip.
 */
export function pickHint(g: MusicPickGroup): string {
  if (g.songs.some((s) => s.on)) return "";
  if (!g.canUse) return g.songs.length > 1 ? "都在素材里" : "在素材里";
  return g.elsewhere ? "时间线上是另一版" : "还没放上时间线";
}
