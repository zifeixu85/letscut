import { useCallback, useState } from "react";
import { describeParams } from "../../core/generate/models.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { VideoPopover } from "../components/MediaPreview.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type GroupState, type GroupVersion } from "./api.ts";
import { useGenerationVersions, useGroup, useModels, usePanelRequests, type PanelMode } from "./hooks.ts";
import { hhmm, Picture } from "./parts.tsx";
import { RerollActions } from "./RerollActions.tsx";
import { canPay, WINDOW_HINT } from "./window.ts";
import "./generate.css";
import { cost } from "../keys/cost.ts";
import { taskWords } from "../ui/tasks.ts";

/**
 * The inspector's 「AI 生成」 block for a generated clip (docs/research/2026-10-29-ai-generation.md §5, figure ④): the
 * version strip of its group (click one to put it in this clip), how this version was made, what the group cost, and
 * the rerolls. Nothing shows for clips that were not generated through the card.
 */

export interface GenerationSectionProps {
  projectId: string;
  clipId: string;
  assetId: string;
  /** put words in the chat box (「说说哪里不好，让 AI 改写」) */
  onDraft?: (text: string) => void;
}

export function GenerationSection({ projectId, clipId, assetId, onDraft }: GenerationSectionProps) {
  const tags = useGenerationVersions(projectId);
  if (!tags[assetId]) return null;
  return <GroupBlock key={tags[assetId]!.group} projectId={projectId} clipId={clipId} assetId={assetId} onDraft={onDraft} />;
}

const ACTIVE = ["approved", "submitting", "queued", "running", "downloading"];

function GroupBlock({ projectId, clipId, assetId, onDraft }: GenerationSectionProps) {
  const { st, setSt } = useGroup(projectId, assetId, clipId);
  const [panel, setPanel] = useState<PanelMode | null>(null);
  const open = useCallback((mode: PanelMode) => setPanel(mode === "recipe" ? null : mode), []);
  usePanelRequests(clipId, open);
  const models = useModels();
  const group = st?.group;
  if (!group || !st?.limits) return null;
  const shown = group.versions.find((v) => v.takeId === (st.from ?? group.current)) ?? group.versions.at(-1)!;
  const recipe = group.recipes[shown.itemId]!;
  const made = group.versions.filter((v) => v.status !== "failed");
  const name = models?.[group.kind].models.find((m) => m.key === recipe.model)?.name ?? recipe.model;
  return (
    <section className="gen-sec" aria-label={t("generate.dock.title")}>
      <header className="gen-sec-head">
        <span className="gen-sec-title"><I.sparkle size={13} />{t("generate.dock.title")}</span>
        <span className="muted small">{t("generate.section.group", { n: made.length, spent: cost(group.spent) })}</span>
      </header>
      <Strip projectId={projectId} clipId={clipId} st={st} onChange={setSt} onReroll={() => setPanel(null)} />
      <dl className="gen-recipe">
        <dt>{t("generate.field.model")}</dt><dd>{name} · {describeParams(group.kind, recipe.params, recipe.music)}</dd>
        <dt>{t("generate.field.prompt")}</dt><dd className="gen-recipe-prompt"><span data-user-content="">{recipe.prompt}</span><button type="button" className="gen-link" onClick={() => setPanel("prompt")}>{t("generate.section.editPrompt")}</button></dd>
        <dt>{t("generate.section.thisVersion")}</dt><dd>{[t("generate.version", { n: shown.n }), cost(shown.billed ?? shown.credits), shown.doneAt ? t("generate.section.madeAt", { time: hhmm(shown.doneAt) }) : ""].filter(Boolean).join(" · ")}</dd>
        {recipe.replace?.skipped && <><dt /><dd className="gen-fit">{taskWords(recipe.replace.skipped, recipe.replace.skippedMsg)}</dd></>}
      </dl>
      <RerollActions projectId={projectId} st={st} clipId={clipId} panel={panel} setPanel={setPanel} onDraft={onDraft} onDone={setSt} />
    </section>
  );
}

/** The versions of the group: the one in this clip outlined, the ones being made with their progress. */
function Strip({ projectId, clipId, st, onChange, onReroll }: { projectId: string; clipId: string; st: GroupState; onChange: (s: GroupState) => void; onReroll: () => void }) {
  const jobs = useEditor((s) => s.jobs);
  const [big, setBig] = useState<GroupVersion | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const group = st.group!;
  const current = group.current;
  const media = (v: GroupVersion) => (group.kind === "video" ? `/media/${projectId}/${v.assetId}/poster.jpg` : `/media/${projectId}/${v.assetId}`);
  const put = async (v: GroupVersion) => {
    setErr(null);
    try {
      await genApi.use(projectId, v.takeId, clipId);
      onChange(await genApi.group(projectId, v.assetId!, clipId));
    } catch (e) { setErr(errText(e)); }
  };
  const retry = async (v: GroupVersion) => {
    // a new paid task: only from the app window
    if (!canPay(st.limits)) { setErr(WINDOW_HINT); return; }
    setErr(null);
    try { await genApi.retry(projectId, v.takeId); onChange(await genApi.group(projectId, group.versions.find((x) => x.takeId === current)?.assetId ?? v.assetId ?? "", clipId)); } catch (e) { setErr(errText(e)); }
  };
  return (
    <>
      <div className="gen-strip" role="list" aria-label={t("generate.section.versions")}>
        {group.versions.map((v) => {
          const job = v.jobId ? jobs[v.jobId] : undefined;
          const making = ACTIVE.includes(v.status);
          const failed = v.status === "failed";
          const pct = making && job?.status === "running" ? Math.round(job.progress * 100) : null;
          return (
            <button key={v.takeId} type="button" role="listitem" className={`gen-ver ${group.kind} ${v.takeId === current ? "cur" : ""} ${making ? "making" : ""} ${failed ? "failed" : ""}`}
              disabled={making} onClick={() => (failed ? void retry(v) : v.takeId === current ? setBig(v) : void put(v))}
              title={failed ? t("generate.strip.failedTip", { n: v.n, reason: taskWords(v.error ?? "", v.errorMsg) }) : making ? t("generate.strip.makingTip", { n: v.n }) : v.takeId === current ? t("generate.strip.currentTip", { n: v.n }) : t("generate.strip.useTip", { n: v.n })}>
              {v.assetId && group.kind !== "music" && <Picture key={media(v)} src={media(v)} />}
              {group.kind === "music" && !making && !failed && <I.music size={16} />}
              <span className="v">v{v.n}</span>
              {making && <span className="pct">{pct !== null ? `${pct}%` : t("generate.row.queued")}</span>}
              {failed && <span className="pct">{t("task.retry")}</span>}
            </button>
          );
        })}
      </div>
      {err && <p className="gen-err">{err}</p>}
      {big?.assetId && (
        <VideoPopover src={`/media/${projectId}/${big.assetId}`} image={group.kind === "image"} poster={group.kind === "video" ? media(big) : undefined} title={`${group.label} · ${t("generate.version", { n: big.n })}`} meta={`${cost(big.billed ?? big.credits)}`} onClose={() => { setBig(null); onReroll(); }} />
      )}
    </>
  );
}
