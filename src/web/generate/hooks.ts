import { useCallback, useEffect, useState } from "react";
import type { Records } from "../../core/generate/recommend.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type GroupState, type ModelsView, type VersionTag } from "./api.ts";

/** What the generation card, the inspector's 「AI 生成」 block and the timeline share. */

export function useModels(): ModelsView | null {
  const [m, setM] = useState<ModelsView | null>(null);
  useEffect(() => { genApi.models().then(setM).catch(() => {}); }, []);
  return m;
}

/** the user's record per model, while there is something to choose (it only orders the offers: none on failure) */
export function useRecords(wanted: boolean): Records | null {
  const [r, setR] = useState<Records | null>(null);
  useEffect(() => { if (wanted) genApi.records().then(setR, () => setR({})); }, [wanted]);
  return r;
}

/** a key that changes whenever a generation job of the project starts or ends */
function useGenerateJobsKey(projectId: string | undefined): string {
  return useEditor((s) => Object.values(s.jobs).filter((j) => j.kind === "generate" && j.projectId === projectId).map((j) => `${j.id}:${j.status}`).join(","));
}

/** one request per project and job state, shared by every badge on the timeline */
const tagCache = new Map<string, { key: string; value: Promise<Record<string, VersionTag>> }>();

/** Every generated asset of the project → which version of which group it is (refreshed as generation jobs end). */
export function useGenerationVersions(projectId: string | undefined): Record<string, VersionTag> {
  const [tags, setTags] = useState<Record<string, VersionTag>>({});
  const key = useGenerateJobsKey(projectId);
  useEffect(() => {
    if (!projectId) return;
    let gone = false;
    let hit = tagCache.get(projectId);
    if (!hit || hit.key !== key) {
      const value = genApi.versions(projectId);
      hit = { key, value };
      tagCache.set(projectId, hit);
      value.catch(() => { if (tagCache.get(projectId)?.value === value) tagCache.delete(projectId); });
    }
    hit.value.then((v) => { if (!gone) setTags(v); }, () => {});
    return () => { gone = true; };
  }, [projectId, key]);
  return tags;
}

/** The group a generated asset belongs to, as one clip shows it; asked again when the edit or a job changes. */
export function useGroup(projectId: string, assetId: string | undefined, clipId?: string): { st: GroupState | null; reload: () => void; setSt: (s: GroupState) => void } {
  const [st, setSt] = useState<GroupState | null>(null);
  const [tick, setTick] = useState(0);
  const key = useGenerateJobsKey(projectId);
  const version = useEditor((s) => s.project?.version ?? 0);
  const active = st?.group?.versions.some((v) => !["done", "failed"].includes(v.status)) ?? false;
  useEffect(() => {
    if (!assetId) return;
    let gone = false;
    genApi.group(projectId, assetId, clipId).then((s) => { if (!gone) setSt(s); }, () => {});
    // progress shows from the job; the version strip itself is asked again while something is being made
    const timer = active ? setTimeout(() => setTick((n) => n + 1), 3000) : undefined;
    return () => { gone = true; if (timer) clearTimeout(timer); };
  }, [projectId, assetId, clipId, key, version, tick, active]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { st, reload, setSt };
}

export type PanelMode = "model" | "prompt" | "recipe";
let asked: { clipId: string; mode: PanelMode; at: number } | null = null;

/** The clip menu's 换模型重抽… / 改提示词重抽… / 看配方: the inspector's 「AI 生成」 block of that clip opens it. */
export function openGenerationPanel(clipId: string, mode: PanelMode): void {
  asked = { clipId, mode, at: Date.now() };
  dispatchEvent(new CustomEvent("aicut:generation-panel", { detail: asked }));
}

/** Follow those requests for one clip (one asked just before this block appeared counts too). */
export function usePanelRequests(clipId: string, open: (mode: PanelMode) => void): void {
  useEffect(() => {
    if (asked && asked.clipId === clipId && Date.now() - asked.at < 3000) { open(asked.mode); asked = null; }
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ clipId: string; mode: PanelMode }>).detail;
      if (d.clipId === clipId) { open(d.mode); asked = null; }
    };
    addEventListener("aicut:generation-panel", on);
    return () => removeEventListener("aicut:generation-panel", on);
  }, [clipId, open]);
}
