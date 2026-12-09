import { useEffect, useState } from "react";
import { sceneById } from "../../core/scenes.ts";
import { I } from "../components/icons.tsx";
import { ago, tc } from "../lib/format.ts";
import { api, type UsageSummary } from "../lib/api.ts";
import { busyJobs } from "../lib/auto-flow.ts";
import { apiCostText, apiNote, hasApiCost, projectFacts, tokenCount, tokenNote, unsureNote, usageLines, usageTotal } from "../lib/project-info.ts";
import { useEditor } from "../lib/store.ts";
import { OPEN_SCENES_EVENT } from "./ChatCards.tsx";
import { fmt, lang, t } from "../../core/i18n/index.ts";

/** The inspector with nothing selected: what this video is, at a glance. */
export function ProjectInfo({ selected }: { selected: number }) {
  const project = useEditor((s) => s.project)!;
  const sceneId = useEditor((s) => s.meta.scene);
  const f = projectFacts(project);
  const scene = sceneById(sceneId);
  return (
    <div className="inspector proj-info">
      <header className="pi-head">
        <span className="pi-kicker">{t("editor.project.current")}</span>
        <strong title={project.name}>{project.name}</strong>
      </header>
      <dl className="pi-facts">
        <div><dt>{t("editor.project.picture")}</dt><dd>{f.aspect} · {f.size} · {f.fps}fps</dd></div>
        <div><dt>{t("editor.project.length")}</dt><dd className="mono">{f.duration ? tc(f.duration) : t("editor.project.empty")}</dd></div>
        <div>
          <dt>{t("editor.project.style")}</dt>
          <dd>
            {scene?.name ?? t("editor.project.styleNone")}
            <button className="pi-link" title={t("editor.project.styleChangeTip")} onClick={() => dispatchEvent(new Event(OPEN_SCENES_EVENT))}>{t("editor.project.styleChange")}</button>
          </dd>
        </div>
        {f.captions && <div><dt>{t("editor.project.captions")}</dt><dd>{f.captions}</dd></div>}
        {f.extra.length > 0 && <div><dt>{t("editor.project.extra")}</dt><dd>{t("editor.project.extraList", { items: f.extra })}</dd></div>}
        {f.duckTo !== undefined && <div><dt>{t("editor.project.music")}</dt><dd>{t("editor.project.duckTo", { n: f.duckTo })}</dd></div>}
      </dl>
      {f.counts.length > 0 && (
        <ul className="pi-counts" aria-label={t("editor.project.contentAria")}>
          {f.counts.map((c) => <li key={c.kind}><span className={`swatch k-${c.kind}`} />{c.label}</li>)}
        </ul>
      )}
      <ProjectUsage projectId={project.id} />
      <p className="pi-meta">{t("editor.project.meta", { total: f.assets.total, used: f.assets.used, version: project.version, ago: ago(project.updatedAt) })}</p>
      <p className="pi-hint"><I.target size={13} />{selected > 1 ? t("editor.project.selectedHint", { n: selected }) : t("editor.project.selectHint")}</p>
    </div>
  );
}

/** A small 「?」: the explanation shows on hover and on keyboard focus (the page's tooltip layer reads data-tip). */
function Help({ name, desc }: { name: string; desc: string }) {
  return <span className="pi-help" tabIndex={0} role="img" aria-label={t("editor.project.helpLabel", { name, desc })} data-tip={name} data-tip-desc={desc.split("\n").join(t("editor.project.helpJoin"))}>?</span>;
}

/**
 * What this video has cost: the API 费用 (only when something was really paid), the 积分 and the tokens, then every service and model on its own row, in its
 * own unit. Refreshed when the AI or a background job finishes.
 */
function ProjectUsage({ projectId }: { projectId: string }) {
  const running = useEditor((s) => s.chatRunning);
  const jobs = busyJobs(useEditor((s) => s.jobs)).length;
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  useEffect(() => {
    let live = true;
    api.usage(projectId).then((u) => { if (live) setUsage(u); }).catch(() => { if (live) setUsage(null); });
    return () => { live = false; };
  }, [projectId, running, jobs]);
  if (!usage) return null;
  const lines = usageLines(usage);
  const total = usageTotal(usage);
  const unsure = unsureNote(usage);
  const since = usage.since ? (lang() === "zh" ? new Date(usage.since).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : fmt.date(usage.since, { month: "numeric", day: "numeric" })) : null;
  return (
    <section className="pi-usage" aria-labelledby="pi-usage-title">
      {/* the explanations sit behind 「?」 (太啰嗦) */}
      <h3 id="pi-usage-title">{t("editor.project.usage.title")}{since && <em>{t("editor.project.usage.since", { date: since })}</em>}<Help name={t("editor.project.usage.localFree")} desc={t("editor.project.usage.localFreeDesc")} /></h3>
      {lines.length > 0 && (
        <div className={`pi-usage-total${hasApiCost(usage) ? "" : " two"}`}>
          {hasApiCost(usage) && <div><b>{apiCostText(usage)}</b><span>{t("editor.project.usage.api")}<Help name={t("editor.project.usage.api")} desc={apiNote()} /></span></div>}
          <div><b>{total.credits}</b><span>{t("editor.project.usage.credits")}<Help name={t("editor.project.usage.credits")} desc={t("editor.project.usage.creditsNote", { unsure })} /></span></div>
          <div><b>{tokenCount(total.tokens)}</b><span>token<Help name="token" desc={tokenNote(usage)} /></span></div>
        </div>
      )}
      {lines.length ? (
        <dl>
          {lines.map((l) => (
            <div key={l.key}>
              <dt title={l.label}>{l.label}</dt>
              <dd><b>{l.value}</b><Help name={l.label} desc={l.detail} /></dd>
            </div>
          ))}
        </dl>
      ) : <p className="pi-usage-empty">{t("editor.project.usage.none")}</p>}
    </section>
  );
}
