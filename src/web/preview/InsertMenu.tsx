import { useEffect, useState } from "react";
import { t as tr } from "../../core/i18n/index.ts";
import type { NumberMoment } from "../../core/visuals/numbers.ts";
import { TEMPLATES } from "../../core/visuals/templates.ts";
import { VISUAL_STYLES } from "../../core/styles.ts";
import { THEMES } from "../../core/visuals/themes.ts";
import { named } from "../lib/catalog.ts";
import { tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { ProgressBarPanel } from "../progressbar/ProgressBarPanel.tsx";
import { BrollPicker } from "./BrollPicker.tsx";
import { ParamsEditor } from "./ParamsEditor.tsx";
import { SAMPLE_PARAMS, TemplatePreview } from "./TemplatePreview.tsx";
import { V } from "./vicons.tsx";
import { visualsApi, type BrollCandidate, type FootageSource, type WindowOpts } from "./visualsApi.ts";

/**
 * The 包装 page of the left panel: packaging at the playhead, without changing the edit — a chart or card drawn from a
 * template (live preview, rebuilt for every size), or footage that takes over the picture while the speaker shrinks
 * into a corner circle. Numbers found in the speech are offered as one-click charts. The picture and the timeline stay
 * in view, so it is laid out for the panel's width, down to its narrowest.
 */

type Section = "chart" | "card" | "broll" | "progress";
const sections = (): Array<{ id: Section; name: string; hint: string }> => [
  { id: "chart", name: tr("editor.insert.chart"), hint: tr("editor.insert.chartHint") },
  { id: "card", name: tr("editor.insert.card"), hint: tr("editor.insert.cardHint") },
  { id: "broll", name: tr("editor.insert.footage"), hint: tr("editor.insert.footageHint") },
  { id: "progress", name: tr("editor.insert.progress"), hint: tr("editor.insert.progressHint") },
];
const STYLE_KEY = "aicut.visualStyle";

export function usePackStyle(): [string, (s: string) => void] {
  const [style, setStyle] = useState(() => { try { return localStorage.getItem(STYLE_KEY) || "data"; } catch { return "data"; } });
  return [style, (s) => { setStyle(s); try { localStorage.setItem(STYLE_KEY, s); } catch { /* private mode */ } }];
}

export function StylePicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  return (
    <div className="vz-styles" role="radiogroup" aria-label={tr("editor.insert.styles")}>
      {VISUAL_STYLES.map((raw) => {
        const s = named("visual", raw);
        const th = THEMES.find((t) => t.id === s.id);
        return (
          <button key={s.id} role="radio" aria-checked={value === s.id} className={`ui-pick ${value === s.id ? "on" : ""}`} title={tr("editor.insert.nameTip", { name: s.name, hint: s.hint })} onClick={() => onChange(s.id)}>
            <i style={{ background: th?.panel, borderColor: th?.accent }}><b style={{ background: th?.accent }} /></i>{s.name}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The playhead, held still while the video plays: this page can stay open then, and what follows it here (a start
 * time, the frame behind a preview) has no need to redraw every frame.
 */
export function useRestingPlayhead(): number {
  const [at, setAt] = useState(() => useEditor.getState().playhead);
  useEffect(() => useEditor.subscribe((s) => { if (!s.playing) setAt(s.playhead); }), []);
  return at;
}

/** The main picture at a time, behind graphic previews. */
const frameAt = (projectId: string, us: number) => `/api/visuals/projects/${projectId}/frame?t=${(us / 1e6).toFixed(1)}`;

function GraphicTab({ group, projectId, at }: { group: "chart" | "card"; projectId: string; at: number }) {
  const project = useEditor((s) => s.project)!;
  const toast = useEditor((s) => s.toast);
  const seek = useEditor((s) => s.seek);
  const [style, setStyle] = usePackStyle();
  const templates = TEMPLATES.filter((t) => t.group === group);
  const [tpl, setTpl] = useState(templates[0]!.id);
  const [params, setParams] = useState<Record<string, unknown>>(SAMPLE_PARAMS[templates[0]!.id] ?? {});
  const [start, setStart] = useState(at);
  const [busy, setBusy] = useState(false);
  const [moments, setMoments] = useState<NumberMoment[] | null>(null);
  const info = templates.find((t) => t.id === tpl)!;
  const [seconds, setSeconds] = useState(info.seconds);
  const { width, height } = project.settings;
  useEffect(() => { setStart(at); }, [at]);
  useEffect(() => {
    if (group !== "chart") return;
    void visualsApi.moments(projectId).then((r) => setMoments(r.numbers)).catch(() => setMoments([]));
  }, [group, projectId, project.version]);
  // charts share their title and data: switching between them keeps what was typed (cards start from samples)
  const pick = (id: string) => {
    const keep = group === "chart" && TEMPLATES.find((t) => t.id === tpl)?.group === "chart" && params !== SAMPLE_PARAMS[tpl];
    setTpl(id);
    if (!keep) setParams(SAMPLE_PARAMS[id] ?? {});
    setSeconds(TEMPLATES.find((t) => t.id === id)!.seconds);
  };
  const insert = async (template = tpl, p = params, when = start) => {
    setBusy(true);
    try {
      const r = await visualsApi.addVisual(projectId, { template, params: p, style, start: Math.round(when), seconds });
      const name = TEMPLATES.find((t) => t.id === template)?.name ?? tr("editor.insert.graphic");
      toast({ tone: "ok", text: tr("editor.insert.added", { time: tc(when), name, why: r.why ?? "", corner: Boolean(r.speakerWindow) }) });
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return (
    <div className="vz-insert-body">
      {group === "chart" && moments && moments.length > 0 && (
        <section className="vz-moments">
          <h4>{tr("editor.insert.numbers")} <small>{tr("editor.insert.numbersHint")}</small></h4>
          <div className="vz-moment-list">
            {moments.map((m) => (
              <button key={m.start} className="vz-moment" title={tr("editor.insert.nameTip", { name: m.text, hint: m.suggestion.reason })} onClick={() => { pick(m.suggestion.template); setParams({ ...m.suggestion.params }); setStart(m.start); seek(m.start); }}>
                <b>{tc(m.start)}</b><span>{m.mentions.map((x) => x.raw).join(" · ")}</span><em>{TEMPLATES.find((t) => t.id === m.suggestion.template)?.name}</em>
              </button>
            ))}
          </div>
        </section>
      )}
      <div className="vz-tpl-row" role="radiogroup" aria-label={tr("editor.insert.template")}>
        {templates.map((t) => (
          <button key={t.id} role="radio" aria-checked={tpl === t.id} className={`vz-tpl ${tpl === t.id ? "on" : ""}`} title={tr("editor.insert.nameTip", { name: t.name, hint: t.hint })} onClick={() => pick(t.id)}>
            <TemplatePreview template={t.id} style={style} width={width} height={height} />
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div className="vz-compose">
        <div className="vz-compose-preview">
          <TemplatePreview template={tpl} params={params} style={style} width={width} height={height} backdrop={frameAt(projectId, start)} title={tr("editor.insert.previewTip")} />
          <p className="vz-hint">{info.hint}</p>
        </div>
        <div className="vz-compose-form">
          <ParamsEditor template={tpl} params={params} onChange={setParams} />
          <label className="vz-field" title={tr("editor.insert.durationTip")}><span>{tr("editor.insert.duration")}</span><input type="range" min={2} max={12} step={0.5} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} /><b>{seconds}s</b></label>
        </div>
      </div>
      <h4>{tr("editor.insert.style")}</h4>
      <StylePicker value={style} onChange={setStyle} />
      <footer className="vz-insert-foot">
        <span className="muted small">{tr("editor.insert.placedAt")} <b>{tc(start)}</b>{start !== at && <button className="chip link" onClick={() => setStart(at)}>{tr("editor.insert.moveToPlayhead", { time: tc(at) })}</button>}</span>
        <button className="btn primary" disabled={busy} onClick={() => void insert()}>{busy ? tr("editor.insert.generating") : tr("editor.insert.addTemplate", { name: info.name })}</button>
      </footer>
    </div>
  );
}

export function SpeakerOptions({ value, onChange }: { value: WindowOpts; onChange: (v: WindowOpts) => void }) {
  return (
    <div className="vz-speaker-opts">
      <div className="vz-corners" role="radiogroup" aria-label={tr("editor.insert.cornerPos")}>
        {(["tl", "tr", "bl", "br"] as const).map((c) => (
          <button key={c} role="radio" aria-checked={value.corner === c} className={value.corner === c ? "on" : ""} title={{ tl: tr("editor.insert.cornerTl"), tr: tr("editor.insert.cornerTr"), bl: tr("editor.insert.cornerBl"), br: tr("editor.insert.cornerBr") }[c]} onClick={() => onChange({ ...value, corner: c })}><V.corner corner={c} size={22} /></button>
        ))}
      </div>
      <div className="vz-seg" role="group" aria-label={tr("editor.visual.shape")}>
        <button className={value.shape !== "rounded" ? "on" : ""} title={tr("editor.insert.circleTip")} onClick={() => onChange({ ...value, shape: "circle" })}><V.circle size={14} />{tr("editor.visual.shapeCircle")}</button>
        <button className={value.shape === "rounded" ? "on" : ""} title={tr("editor.insert.roundedTip")} onClick={() => onChange({ ...value, shape: "rounded" })}><V.rounded size={14} />{tr("editor.visual.shapeRounded")}</button>
      </div>
      <label className="vz-field" title={tr("editor.insert.sizeTip")}><span>{tr("editor.insert.size")}</span><input type="range" min={0.16} max={0.5} step={0.01} value={value.size ?? 0.3} onChange={(e) => onChange({ ...value, size: Number(e.target.value) })} /></label>
    </div>
  );
}

function BrollTab({ projectId, at }: { projectId: string; at: number }) {
  const toast = useEditor((s) => s.toast);
  const [picked, setPicked] = useState<BrollCandidate | null>(null);
  const [mode, setMode] = useState<"fill" | "window">("fill");
  const [speaker, setSpeaker] = useState(true);
  const [win, setWin] = useState<WindowOpts>({ corner: "tr", shape: "circle", size: 0.3 });
  const [seconds, setSeconds] = useState(4);
  const [busy, setBusy] = useState(false);
  const insert = async () => {
    if (!picked) return;
    setBusy(true);
    const source: FootageSource = picked.stock ? { stock: picked.stock } : picked.assetId ? { assetId: picked.assetId } : { path: picked.path! };
    try {
      await visualsApi.footage(projectId, source, { start: Math.round(at), duration: Math.round(seconds * 1e6), mode, speaker: mode === "fill" && speaker ? win : false });
      toast({ tone: "ok", text: tr("editor.insert.footageAdded", { time: tc(at), corner: mode === "fill" && speaker }) });
    } catch (e) { toast({ tone: "error", text: e instanceof Error ? e.message : String(e) }); } finally { setBusy(false); }
  };
  return (
    <div className="vz-insert-body">
      <BrollPicker projectId={projectId} pickedRef={picked?.ref} onPick={setPicked} compact />
      <div className="vz-broll-opts">
        <div className="vz-seg" role="group" aria-label={tr("editor.insert.how")}>
          <button className={mode === "fill" ? "on" : ""} title={tr("editor.insert.fillTip")} onClick={() => setMode("fill")}><V.broll size={14} />{tr("editor.insert.fill")}</button>
          <button className={mode === "window" ? "on" : ""} title={tr("editor.insert.windowTip")} onClick={() => setMode("window")}><V.rounded size={14} />{tr("editor.insert.window")}</button>
        </div>
        {mode === "fill" && <label className="vz-check" title={tr("editor.insert.shrinkSpeakerTip")}><input type="checkbox" checked={speaker} onChange={(e) => setSpeaker(e.target.checked)} />{tr("editor.insert.shrinkSpeaker")}</label>}
        {mode === "fill" && speaker && <SpeakerOptions value={win} onChange={setWin} />}
        <label className="vz-field" title={tr("editor.insert.footageDurationTip")}><span>{tr("editor.insert.duration")}</span><input type="range" min={1} max={12} step={0.5} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} /><b>{seconds}s</b></label>
      </div>
      <footer className="vz-insert-foot">
        <span className="muted small">{picked ? <><span data-user-content>{tr("editor.insert.useFrom", { name: picked.name })}</span> <b>{tc(at)}</b>{tr("editor.insert.useFromTail") ? ` ${tr("editor.insert.useFromTail")}` : ""}</> : tr("editor.insert.pickFirst")}</span>
        <button className="btn primary" disabled={!picked || busy} onClick={() => void insert()}>{busy ? tr("editor.insert.inserting") : tr("editor.insert.insertFootage")}</button>
      </footer>
    </div>
  );
}

/** the part last used, for coming back to the page */
let lastSection: Section | null = null;

export function PackagePanel() {
  const projectId = useEditor((s) => s.project!.id);
  const at = useRestingPlayhead();
  const [section, setSection] = useState(lastSection);
  const open = (s: Section | null) => { lastSection = s; setSection(s); };
  const all = sections();
  const info = all.find((s) => s.id === section);
  if (!info) {
    return (
      <div className="vz-panel">
        {all.map((s) => <button key={s.id} type="button" className="vz-entry" title={tr("editor.insert.nameTip", { name: s.name, hint: s.hint })} onClick={() => open(s.id)}><span className="vz-entry-text"><b>{s.name}</b><small>{s.hint}</small></span><i aria-hidden="true">›</i></button>)}
      </div>
    );
  }
  return (
    <div className="vz-panel">
      <header className="vz-panel-head"><button type="button" className="vz-back" title={tr("editor.insert.backTip")} onClick={() => open(null)}>{tr("editor.insert.back")}</button><b>{info.name}</b></header>
      {info.id === "broll" ? <BrollTab projectId={projectId} at={at} /> : info.id === "progress" ? <ProgressBarPanel /> : <GraphicTab key={info.id} group={info.id} projectId={projectId} at={at} />}
    </div>
  );
}
