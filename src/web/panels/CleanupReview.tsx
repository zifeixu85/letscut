import { useEffect, useMemo, useState } from "react";
import { t as tx } from "../../core/i18n/index.ts";
import { boldParts } from "../captions/rich.tsx";
import { I } from "../components/icons.tsx";
import { api, type CleanSuggestion } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";

interface Props { onMarks: (m: Map<string, string>) => void; onClose: () => void }

/** Review list for filler / pause / retake suggestions. "delete" items are pre-checked; "check" items need a decision. */
export function CleanupReview({ onMarks, onClose }: Props) {
  const project = useEditor((s) => s.project)!;
  const seek = useEditor((s) => s.seek);
  const toast = useEditor((s) => s.toast);
  const [pauseOver, setPauseOver] = useState(0.7);
  const [plan, setPlan] = useState<CleanSuggestion[] | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api.cleanPlan(project.id, pauseOver, 0.25).then((p) => {
        if (!live) return;
        setPlan(p);
        setChecked(new Set(p.filter((x) => x.action === "delete").map((x) => x.id)));
      }).catch((e) => toast({ tone: "error", text: errText(e) }));
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [project.id, project.version, pauseOver, toast]);

  // highlight affected words in the transcript
  const marks = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of plan ?? []) {
      if (!checked.has(s.id)) continue;
      const a = project.assets.find((x) => x.id === s.assetId);
      a?.words?.forEach((w, i) => { if (w.start >= s.start - 5_000 && w.end <= s.end + 5_000) m.set(`${a.id}:${i}`, s.kind); });
    }
    return m;
  }, [plan, checked, project.assets]);
  useEffect(() => onMarks(marks), [marks, onMarks]);

  const chosen = (plan ?? []).filter((s) => checked.has(s.id));
  const seconds = chosen.reduce((n, s) => n + (s.end - s.start), 0) / 1e6;

  const apply = async () => {
    if (!chosen.length) return;
    setBusy(true);
    try {
      await api.cuts(project.id, chosen.map((s) => ({ assetId: s.assetId, start: s.start, end: s.end })), tx("editor.cleanup.undoLabel", { n: chosen.length }));
      toast({ tone: "ok", text: tx("editor.cleanup.done", { n: chosen.length, secs: seconds.toFixed(1) }), action: { label: tx("editor.cleanup.undo"), run: () => void useEditor.getState().undo() } });
      onClose();
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string) => setChecked((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="cleanup">
      <div className="cleanup-head">
        <label className="slider">
          <span>{boldParts(tx("editor.cleanup.pauseOver", { s: pauseOver.toFixed(1) }))}</span>
          <input type="range" min={0.3} max={2} step={0.1} value={pauseOver} onChange={(e) => setPauseOver(Number(e.target.value))} />
        </label>
        <button className="icon-btn ghost" aria-label={tx("editor.cleanup.closeAria")} title={tx("editor.cleanup.closeTip")} onClick={onClose}><I.close size={14} /></button>
      </div>
      {plan === null ? <div className="skeleton-row" /> : plan.length === 0 ? (
        <p className="muted small">{tx("editor.cleanup.clean")}</p>
      ) : (
        <ul className="cleanup-list">
          {plan.map((s) => (
            <li key={s.id} className={`cl-item k-${s.kind} ${checked.has(s.id) ? "on" : ""}`}>
              <input type="checkbox" checked={checked.has(s.id)} onChange={() => toggle(s.id)} aria-label={tx("editor.cleanup.itemAria", { kind: tx(`editor.cleanup.kind.${s.kind}`), text: s.text })} />
              <span className="cl-kind">{tx(`editor.cleanup.kind.${s.kind}`)}</span>
              <button className="cl-text" data-user-content onClick={() => {
                const c = project.tracks.flatMap((t) => t.clips).find((x) => x.assetId === s.assetId && s.start >= x.in && s.start < x.in + x.duration * x.speed);
                if (c) seek(c.start + (s.start - c.in) / c.speed);
              }}>{s.text}</button>
              {s.action === "check" && <span className="chip warn" title={s.held ? tx(`editor.cleanup.held.${s.held}`) : s.reason}>{tx("editor.cleanup.check")}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="cleanup-foot">
        <span className="muted small">{tx("editor.cleanup.selected", { n: chosen.length, secs: seconds.toFixed(1) })}</span>
        <button className="btn primary sm" disabled={!chosen.length || busy} onClick={() => void apply()}><I.scissors size={13} />{busy ? tx("editor.cleanup.busy") : tx("editor.cleanup.apply")}</button>
      </div>
    </div>
  );
}
