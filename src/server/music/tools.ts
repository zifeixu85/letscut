import { z } from "zod";
import { registerTool } from "../tools.ts";
import { placeMusicOps, swapMusicOps } from "./kind.ts";

registerTool({
  name: "fit_music",
  title: "对齐配乐",
  description: "Fit a piece of music to the edit (free, works for any music: AI-generated, the user's music folder, synthesized): it stops on a bar line, lines the music's own ending up with the end (or with the last sentence when ending=speech), cuts whole bars out of the middle, or loops whole bars when the music is too short — beat-aware, with crossfades on bar lines. Pass assetId to place a music asset (span start/end in seconds, default the whole edit), or clipId of a music clip to fit it again after the edit changed (keeps its start and volume). fit: auto (default) / as-is / trim / backtime / cut / loop. The music still ducks under speech automatically.",
  input: z.object({
    projectId: z.string(),
    assetId: z.string().optional(),
    clipId: z.string().optional(),
    start: z.number().min(0).optional(),
    end: z.number().min(0).optional(),
    ending: z.enum(["speech", "end"]).optional(),
    fit: z.enum(["auto", "as-is", "trim", "backtime", "cut", "loop"]).optional(),
    volume: z.number().min(0).max(2).optional(),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    let result;
    if (i.clipId) {
      const clip = p.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips).find((c) => c.id === i.clipId);
      if (!clip?.assetId) throw new Error("找不到这个音乐片段（clipId 要是音乐轨上的片段）");
      const asset = p.assets.find((a) => a.id === clip.assetId);
      const original = asset?.derivedFrom?.assetId ?? clip.assetId;
      const group = p.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips).filter((c) => c.assetId === clip.assetId).map((c) => c.id);
      if (i.start !== undefined || i.end !== undefined) {
        const placed = await placeMusicOps(ctx.services, i.projectId, original, { start: i.start ?? clip.start / 1e6, end: i.end, volume: i.volume ?? clip.volume, ending: i.ending, fit: i.fit });
        result = { ops: [{ type: "removeClips" as const, clipIds: group }, ...placed.ops], plan: placed.plan };
      } else {
        result = await swapMusicOps(ctx.services, i.projectId, group, original, { ending: i.ending, fit: i.fit });
      }
    } else if (i.assetId) {
      result = await placeMusicOps(ctx.services, i.projectId, i.assetId, { start: i.start, end: i.end, volume: i.volume, ending: i.ending, fit: i.fit });
    } else {
      throw new Error("要给 assetId（铺一首音乐）或 clipId（重新对齐音乐轨上的片段）");
    }
    const r = await ctx.services.store.edit(i.projectId, result.ops, { author: ctx.author, label: `对齐配乐：${result.plan.why}`, turnId: ctx.turnId });
    const placed = r.project.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips).at(-1);
    return { version: r.project.version, mode: result.plan.mode, why: result.plan.why, seconds: Math.round(result.plan.length / 1e5) / 10, startsAt: placed ? placed.start / 1e6 : null };
  },
});
