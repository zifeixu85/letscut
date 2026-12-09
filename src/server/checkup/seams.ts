import type { SeamTiers } from "../../core/checkup/seams.ts";
import { tierAt, type Envelope } from "../../core/cut-points.ts";
import type { Project } from "../../core/model.ts";
import { hardSeams } from "../../core/seams.ts";
import { envelopeFor } from "../envelope.ts";

/**
 * The hard seams in speech of a project as it stands, with how each side sounds there: the same seams and tiers as
 * Services.speechSeams (src/server/services.ts), measured on the project the check was given (switched-off clips
 * already out) and counting the seams whose sound could not be measured instead of leaving them out silently.
 */

export interface MeasuredSeams {
  /** seams with running speech on a side */
  seams: Array<SeamTiers & { trackId: string }>;
  /** hard seams whose two sides were measured */
  measured: number;
  /** hard seams whose sound could not be measured (no sound, unreadable file) */
  unmeasured: number;
}

export async function measureSeams(p: Project): Promise<MeasuredSeams> {
  const seams = p.tracks.flatMap((t) => hardSeams(p, t).map((s) => ({ ...s, trackId: t.id })));
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const envs = new Map<string, Envelope | null>();
  await Promise.all([...new Set(seams.flatMap((s) => [s.left.assetId, s.right.assetId]))].map(async (id) => {
    const asset = id ? assets.get(id) : undefined;
    envs.set(id ?? "", asset ? await envelopeFor(asset) : null);
  }));
  const out: MeasuredSeams = { seams: [], measured: 0, unmeasured: 0 };
  for (const s of seams) {
    const le = envs.get(s.left.assetId ?? "");
    const re = envs.get(s.right.assetId ?? "");
    if (!le || !re) { out.unmeasured++; continue; }
    out.measured++;
    const left = tierAt(le, s.left.in + Math.round(s.left.duration * s.left.speed));
    const right = tierAt(re, s.right.in);
    if (left === "speech" || right === "speech") out.seams.push({ at: s.at, trackId: s.trackId, left, right });
  }
  return out;
}
