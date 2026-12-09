import { useState } from "react";
import { genApi, type PlanView } from "../generate/api.ts";
import { putPlan, refreshPlans } from "../generate/store.ts";
import { MusicTakeRow } from "./MusicTakeRow.tsx";
import { musicPicks, pickHint } from "./picks.ts";
import "./music.css";

/**
 * The songs of a finished AI music card, under its line in the chat (src/web/generate/GenerationRef.tsx): listen to
 * each one, see which is on the music track, and 「用这首」 to put another one there instead — in place, fitted to the
 * bars again, one undoable change (the same route as the dock's 「换上」). Nothing until a song is finished.
 */
export function MusicPick({ projectId, plan }: { projectId: string; plan: PlanView }) {
  const groups = musicPicks(plan);
  // one swap at a time: a second click would act on a track already changing
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!groups.length) return null;
  const use = (takeId: string) => {
    if (busy) return;
    setErr(null);
    setBusy(takeId);
    void genApi.use(projectId, takeId)
      .then((r) => { putPlan(projectId, r.plan); return refreshPlans(projectId, true); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(null));
  };
  return (
    <div className="music-pick ui-ai-made">
      {groups.map((g) => {
        const hint = pickHint(g);
        // nothing of the item on the track: 「用这首」 puts it there rather than swapping
        const placed = g.elsewhere || g.songs.some((s) => s.on);
        return (
          <div key={g.itemId} className="music-pick-group">
            {groups.length > 1 && <b className="music-pick-label">{g.label}</b>}
            {hint && <span className="music-pick-hint">{hint}</span>}
            {g.songs.map((s) => (
              <MusicTakeRow
                key={s.takeId}
                projectId={projectId}
                assetId={s.assetId}
                url={`/media/${projectId}/${s.assetId}`}
                name={`第 ${s.n} 首`}
                {...(s.duration ? { duration: s.duration } : {})}
                {...(s.bpm ? { bpm: s.bpm } : {})}
                {...(s.vocals !== undefined ? { vocals: s.vocals } : {})}
                active={s.on}
                using={busy === s.takeId}
                disabled={busy !== null}
                {...(g.canUse ? { onUse: () => use(s.takeId) } : {})}
                {...(placed ? {} : { useTip: "用这一首：放到音乐轨，按小节对齐；可以撤销" })}
              />
            ))}
          </div>
        );
      })}
      {err && <p className="music-pick-err">{err}</p>}
    </div>
  );
}
