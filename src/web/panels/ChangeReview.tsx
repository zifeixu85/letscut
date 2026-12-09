import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { t } from "../../core/i18n/index.ts";
import { durationChange } from "../../core/diff.ts";
import { I } from "../components/icons.tsx";
import { api, type ChangeVersion, type ChatMessage, type ReviewItem } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { foldList } from "../lib/project-info.ts";
import { useEditor } from "../lib/store.ts";
import { SkillTrail } from "../skills/SkillChatCards.tsx";

const name = (v: ChangeVersion): string => (v === "original" ? t("editor.chat.review.original") : t("editor.chat.review.edited"));
/** places listed before the rest fold away */
const KEEP = 5;

/** Where the clip was when the other version was picked: switching keeps the moment (and keeps playing). */
interface Moment { item: string; t: number; playing: boolean }

/** One change as it was or as it is now. */
function ChangeClip({ item, view, ratio, moment, onRetry }: { item: ReviewItem; view: ChangeVersion; ratio: number; moment: MutableRefObject<Moment>; onRetry: () => void }) {
  const clip = item.clips?.[view];
  if (!clip || clip.status === "rendering") {
    return (
      <div className="sample-stage loading" style={{ aspectRatio: String(ratio) }}>
        <i className="spin" />
        <span>{t("editor.chat.review.making", { name: name(view) })}</span>
      </div>
    );
  }
  if (clip.status === "error") {
    return (
      <div className="sample-stage failed">
        <I.close size={18} />
        <span>{t("editor.chat.review.clipFailed", { error: clip.error ?? t("editor.chat.unknownError") })}</span>
        <button className="btn sm" onClick={onRetry}>{t("editor.chat.retry")}</button>
      </div>
    );
  }
  const keep = (v: HTMLVideoElement) => { moment.current = { item: item.id, t: v.currentTime, playing: !v.paused && !v.ended }; };
  return (
    <div className="sample-stage" style={{ aspectRatio: String(ratio) }}>
      <video
        key={clip.url}
        src={clip.url}
        poster={clip.poster}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          const m = moment.current;
          if (m.item !== item.id) return;
          v.currentTime = Math.min(m.t, Math.max(0, v.duration - 0.05));
          if (m.playing) void v.play().catch(() => {});
        }}
        onTimeUpdate={(e) => keep(e.currentTarget)}
        onPlay={(e) => keep(e.currentTarget)}
        onPause={(e) => keep(e.currentTarget)}
      />
    </div>
  );
}

function ChangeReasons({ changes }: { changes: ChatMessage["changes"] }) {
  const reasons = changes?.filter((change) => change.reason);
  if (!reasons?.length) return null;
  return (
    <ul>{reasons.map((change, i) => (
      <li key={i}><span>{change.label}</span><em data-user-content>{change.reason}</em></li>
    ))}</ul>
  );
}

/**
 * 本轮改了几处: every place the AI changed, in words, a clip of it as it was and as it is now, and a switch
 * back for each place on its own. 撤销这一轮 still takes the whole turn back.
 */
export function ChangeReview({ m, onUndoTurn }: { m: ChatMessage; onUndoTurn: (turnId: string) => void }) {
  const review = m.review!;
  const project = useEditor((s) => s.project)!;
  const seek = useEditor((s) => s.seek);
  const toast = useEditor((s) => s.toast);
  const [pick, setPick] = useState(review.items[0]?.id);
  const item = review.items.find((i) => i.id === pick) ?? review.items[0]!;
  const [view, setView] = useState<ChangeVersion>(item.using);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const moment = useRef<Moment>({ item: "", t: 0, playing: false });
  const requested = useRef(new Set<string>());
  const { shown, hidden, foldable } = foldList(review.items, open || review.items.findIndex((i) => i.id === item.id) >= KEEP, KEEP);
  const steps = m.changes ?? [];
  const first = steps.find((c) => c.before !== undefined);
  const last = [...steps].reverse().find((c) => c.after !== undefined);
  const total = first && last ? durationChange(first.before!, last.after!) : "";
  const ratio = project.settings.width / project.settings.height;

  // a place without its clips yet (past the first few, or a render a restart cut short) gets them when opened
  const render = (id: string) => void api.showChangeClip(project.id, review.turnId, id).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => {
    if (review.expired || requested.current.has(item.id)) return;
    const ready = (v: ChangeVersion) => item.clips?.[v]?.status === "ready" || item.clips?.[v]?.status === "error";
    if (ready("original") && ready("edited")) return;
    requested.current.add(item.id);
    render(item.id);
  }, [item.id, review.expired]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (it: ReviewItem) => {
    setPick(it.id);
    setView(it.using);
    setAsking(null);
    seek(Math.round(it.at * 1e6));
  };

  const target: ChangeVersion = item.using === "edited" ? "original" : "edited";
  const switchTo = async (force: boolean) => {
    setBusy(true);
    try {
      const r = await api.switchChange(project.id, review.turnId, item.id, target, force);
      if (r.changedLater) { setAsking(item.id); return; }
      setAsking(null);
      moment.current = { ...moment.current, item: item.id };
      setView(target);
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="change-card change-review">
      <div className="change-head"><I.sparkle size={13} />{t("editor.chat.review.head", { n: review.items.length })}<SkillTrail m={m} inline /></div>
      {total && <div className="change-total">{t("editor.chat.change.duration", { total })}</div>}
      <ChangeReasons changes={m.changes} />
      {!review.expired && (
        <>
          <ChangeClip item={item} view={view} ratio={ratio} moment={moment} onRetry={() => render(item.id)} />
          <div className="cr-bar">
            <div className="cr-seg" role="group" aria-label={t("editor.chat.review.compareLabel")}>
              {(["original", "edited"] as const).map((v) => (
                <button key={v} className={view === v ? "on" : ""} aria-pressed={view === v} title={t("editor.chat.review.viewTip", { name: name(v), current: item.using === v })} onClick={() => { setView(v); }}>
                  {name(v)}{item.using === v && <i className="cr-dot" aria-label={t("editor.chat.review.currentLabel")} />}
                </button>
              ))}
            </div>
            {item.alone ? (
              <button className="btn sm" disabled={busy} title={target === "original" ? t("editor.chat.review.backTip") : t("editor.chat.review.forwardTip")} onClick={() => void switchTo(false)}>
                <I.undo size={13} />{target === "original" ? t("editor.chat.review.useOriginal") : t("editor.chat.review.useEdited")}
              </button>
            ) : (
              <span className="cr-note">{t("editor.chat.review.withTurn")}</span>
            )}
          </div>
          {asking === item.id && (
            <div className="cr-ask" role="alert">
              <span>{t("editor.chat.review.changedLater")}</span>
              <button className="btn sm" disabled={busy} onClick={() => void switchTo(true)}>{t("editor.chat.review.switchAnyway")}</button>
              <button className="btn sm ghost" onClick={() => setAsking(null)}>{t("editor.chat.review.never")}</button>
            </div>
          )}
        </>
      )}
      <ol className="cr-list ui-ai-made">
        {shown.map((it, k) => (
          <li key={it.id}>
            <button className={`cr-row ui-pick-row ${it.id === item.id && !review.expired ? "on" : ""}`} aria-current={it.id === item.id ? "true" : undefined} onClick={() => choose(it)} title={t("editor.chat.review.rowTip")}>
              <span className="cr-num">{k + 1}</span>
              <span className="cr-text">
                {it.summary}
                {it.using === "original" ? <em className="cr-tag back">{t("editor.chat.review.tagBack")}</em> : it.original && !review.expired ? <em className="cr-tag">{t("editor.chat.review.tagKept")}</em> : null}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {foldable && hidden > 0 && (
        <button className="change-more" aria-expanded={open} onClick={() => setOpen(true)} title={t("editor.chat.review.moreTip")}>{t("editor.chat.review.more", { n: hidden })}<I.back size={11} className="change-chev" /></button>
      )}
      <div className="cr-foot">
        <span className="cr-note">{review.expired ? t("editor.chat.review.expired", { keep: review.keep }) : t("editor.chat.review.within", { keep: review.keep })}</span>
        {!m.pending && m.turnId && <button className="btn sm ghost" onClick={() => onUndoTurn(m.turnId!)}><I.undo size={13} />{t("editor.chat.undoTurn")}</button>}
      </div>
    </div>
  );
}
