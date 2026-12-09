import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { t as tx } from "../../core/i18n/index.ts";
import { captionFixOps, marksFor, type ProofMark } from "../../core/proofread.ts";
import { joinWords, textSize, wordGap } from "../../core/word-text.ts";
import { I } from "../components/icons.tsx";
import { ProgressLine } from "../components/ProgressLine.tsx";
import { api, type SpeechSeam } from "../lib/api.ts";
import { dur, errText, tc } from "../lib/format.ts";
import { playSpan } from "../lib/play-span.ts";
import { useEditor } from "../lib/store.ts";
import { tipOr } from "../lib/read-only.ts";
import { CleanupReview } from "./CleanupReview.tsx";
import { buildTranscript, captionTextOps, isStale, joinedGaps, SEAM_LISTEN_US, sizeText, unrecognized, type TWord } from "./transcript-model.ts";
import { RecognizeMenu, StaleVoiceover, useVoiceSetup } from "./TranscriptTools.tsx";

/** label of the background AI proofreading job (src/server/proofread.ts) */
const PROOF_JOB = "AI 校对文字";

/** Transcript words as text, with the spaces English needs between them. */
const textOf = (ws: TWord[]) => joinWords(ws.map((w) => w.word.text));

/** selected words, and where they are in the scrolled text (px): the centre, the top and the bottom of the selection */
interface Sel { words: TWord[]; x: number; top: number; bottom: number }

export function TranscriptPanel({ onAsk }: { onAsk: (text: string) => void }) {
  const project = useEditor((s) => s.project)!;
  const readOnly = useEditor((s) => s.readOnly);
  const edit = useEditor((s) => s.edit);
  const jobs = useEditor((s) => s.jobs);
  const seek = useEditor((s) => s.seek);
  const toast = useEditor((s) => s.toast);
  const setTranscriptSelection = useEditor((s) => s.setTranscriptSelection);
  const items = useMemo(() => buildTranscript(project), [project]);
  const words = useMemo(() => items.flatMap((i) => (i.type === "word" ? [i.w] : [])), [items]);
  const size = useMemo(() => sizeText(textOf(words)), [words]);
  // words of space-separated scripts (English, the Italian names in a Chinese talk) get a space before them
  const spaceBefore = useMemo(() => new Set(words.filter((w, i) => i > 0 && wordGap(words[i - 1]!.word.text, w.word.text)).map((w) => w.key)), [words]);
  const activeKey = useEditor((s) => {
    const ph = s.playhead;
    let lo = 0, hi = words.length - 1, hit = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (words[m]!.t0 <= ph) { hit = m; lo = m + 1; } else hi = m - 1; }
    return hit >= 0 && ph < words[hit]!.t1 + 400_000 ? words[hit]!.key : null;
  });
  const [sel, setSel] = useState<Sel | null>(null);
  const [cleanup, setCleanup] = useState(false);
  const [marks, setMarks] = useState<Map<string, string>>(new Map());
  const [editing, setEditing] = useState<TWord | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const followTimer = useRef<number | undefined>(undefined);
  // manual scrolling pauses auto-follow for a moment
  const pauseFollow = () => {
    follow.current = false;
    clearTimeout(followTimer.current);
    followTimer.current = window.setTimeout(() => { follow.current = true; }, 2500);
  };

  const transcribing = Object.values(jobs).find((j) => j.kind === "transcribe" && j.status === "running");
  // only what the audience hears: footage used for its picture alone is left out
  const untranscribed = useMemo(() => unrecognized(project), [project]);
  const recognize = (ids: string[]) => void api.transcribe(project.id, ids).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  // a voiceover whose text was changed asks once, after its last word, whether to read it again
  const staleAt = useMemo(() => {
    const at = new Map<string, string>();
    for (const w of words) {
      const a = w.voiceover ? project.assets.find((x) => x.id === w.assetId) : undefined;
      if (a && isStale(a)) at.set(a.id, w.key);
    }
    return new Map([...at].map(([assetId, key]) => [key, assetId]));
  }, [words, project.assets]);
  const voiceSetup = useVoiceSetup(staleAt.size > 0);

  // words the AI proofreading changed and still say what it made them (a word changed back, or again, is no mark)
  const [proof, setProof] = useState<Record<string, ProofMark[]>>({});
  const proofDone = Object.values(jobs).filter((j) => j.label === PROOF_JOB && j.status === "done").map((j) => j.id).join();
  useEffect(() => {
    let live = true;
    api.proofMarks(project.id).then((r) => { if (live) setProof(r.assets); }).catch(() => {});
    return () => { live = false; };
  }, [project.id, proofDone]);
  const fixedAt = useMemo(() => {
    const at = new Map<string, ProofMark>();
    if (!Object.keys(proof).length) return at;
    const assets = new Map(project.assets.map((a) => [a.id, a]));
    const byAsset = new Map<string, ProofMark[]>();
    for (const w of words) {
      if (w.voiceover) continue;
      if (!byAsset.has(w.assetId)) byAsset.set(w.assetId, marksFor(proof, assets.get(w.assetId)!));
      const m = byAsset.get(w.assetId)!.find((x) => x.start === w.word.start && x.end === w.word.end && x.fixed === w.word.text);
      if (m) at.set(w.key, m);
    }
    return at;
  }, [proof, words, project.assets]);
  const fixedWords = useMemo(() => words.filter((w) => fixedAt.has(w.key)), [words, fixedAt]);
  // neighbouring fixed words are one place (医疗 → 一聊 heard a character at a time): shown and switched back together
  const placeOf = useMemo(() => {
    const at = new Map<string, TWord[]>();
    let place: TWord[] = [];
    fixedWords.forEach((w, i) => {
      const prev = fixedWords[i - 1];
      if (!prev || prev.assetId !== w.assetId || w.index !== prev.index + 1) place = [];
      place.push(w);
      at.set(w.key, place);
    });
    return at;
  }, [fixedWords]);
  const heardText = (place: TWord[]) => joinWords(place.map((w) => fixedAt.get(w.key)!.heard));
  const restoreHeard = (place: TWord[]) => {
    setEditing(null);
    const asset = project.assets.find((a) => a.id === place[0]!.assetId)!;
    const back = new Map(place.map((w) => [w.index, fixedAt.get(w.key)!.heard]));
    const next = asset.words!.map((x, i) => (back.has(i) ? { ...x, text: back.get(i)! } : x));
    const caps = captionFixOps(project, place.map((w) => ({ t0: w.t0, t1: w.t1, from: w.word.text, to: back.get(w.index)! })));
    void edit([{ type: "updateAsset", assetId: asset.id, patch: { words: next } }, ...caps], tx("editor.transcript.revertUndo", { to: textOf(place), from: heardText(place) }));
  };
  const places = useMemo(() => [...new Set(placeOf.values())], [placeOf]);
  // the chip steps through them: the next one after the playhead, then round again
  const nextFixed = () => {
    const ph = useEditor.getState().playhead;
    const w = fixedWords.find((x) => x.t0 > ph + 1) ?? fixedWords[0];
    if (w) seek(w.t0 + 1);
  };

  // a deletion that runs into speech is made as chosen and marked on its seam, for a listen; measured on the sound, so
  // asked again whenever a deleted stretch changes. A failed check leaves the marks off: the checkup before export lists them too.
  const gapsKey = useMemo(() => items.flatMap((i) => (i.type === "gap" && Number.isFinite(i.g.at) ? [`${i.g.key}:${i.g.end}:${i.g.at}`] : [])).join(), [items]);
  const [seams, setSeams] = useState<SpeechSeam[]>([]);
  useEffect(() => {
    if (!gapsKey) { setSeams([]); return; }
    let live = true;
    api.seams(project.id).then((r) => { if (live) setSeams(r); }).catch(() => { if (live) setSeams([]); });
    return () => { live = false; };
  }, [project.id, gapsKey]);
  const joined = useMemo(() => joinedGaps(items, seams), [items, seams]);

  useEffect(() => {
    if (!activeKey || !follow.current) return;
    const el = bodyRef.current?.querySelector(`[data-k="${CSS.escape(activeKey)}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeKey]);

  // the bar sits above the selected words, or below them when the top of the panel would cut it off; never past the sides
  useLayoutEffect(() => {
    const pop = popRef.current;
    const body = bodyRef.current;
    if (!sel || !pop || !body) return;
    const gap = 10;
    const above = sel.top - pop.offsetHeight - gap >= body.scrollTop + 4;
    pop.style.top = `${above ? sel.top - pop.offsetHeight - gap : sel.bottom + gap}px`;
    pop.style.left = `${Math.max(8, Math.min(sel.x - pop.offsetWidth / 2, body.clientWidth - pop.offsetWidth - 8))}px`;
  }, [sel]);

  const onMouseUp = (e: MouseEvent) => {
    // a double-click on a word edits it (startEdit): it isn't a selection to cut
    if (e.detail === 2 && (e.target as Element).closest(".t-w")) return;
    const s = getSelection();
    if (!s || s.isCollapsed || !bodyRef.current) { setSel(null); return; }
    const range = s.getRangeAt(0);
    const chosen = words.filter((w) => {
      const el = bodyRef.current!.querySelector(`[data-k="${CSS.escape(w.key)}"]`);
      return el && range.intersectsNode(el);
    });
    if (!chosen.length) { setSel(null); return; }
    const rect = range.getBoundingClientRect();
    const host = bodyRef.current.getBoundingClientRect();
    const top = rect.top - host.top + bodyRef.current.scrollTop;
    setSel({ words: chosen, x: rect.left - host.left + rect.width / 2, top, bottom: top + rect.height });
    const first = chosen[0]!;
    const last = chosen[chosen.length - 1]!;
    setTranscriptSelection({ assetId: first.assetId, start: first.word.start, end: last.word.end, text: textOf(chosen) });
  };

  const cutSelection = async () => {
    if (!sel) return;
    // consecutive words of one asset become one continuous cut (no slivers of the gaps between them)
    const cuts: Array<{ assetId: string; start: number; end: number }> = [];
    let prev: TWord | null = null;
    for (const w of sel.words) {
      const last = cuts[cuts.length - 1];
      if (last && prev && prev.assetId === w.assetId && w.index === prev.index + 1) last.end = w.word.end;
      else cuts.push({ assetId: w.assetId, start: w.word.start, end: w.word.end });
      prev = w;
    }
    try {
      await api.cuts(project.id, cuts, tx("editor.transcript.deleteUndo", { text: textOf(sel.words).slice(0, 16) }));
      getSelection()?.removeAllRanges();
      setSel(null);
      setTranscriptSelection(null);
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const restore = async (assetId: string, start: number, end: number) => {
    try { await api.restore(project.id, assetId, start, end); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const startEdit = (w: TWord) => {
    getSelection()?.removeAllRanges();
    setSel(null);
    setEditing(w);
  };

  const saveWord = async (w: TWord, text: string) => {
    setEditing(null);
    if (!text.trim() || text === w.word.text) return;
    const asset = project.assets.find((a) => a.id === w.assetId)!;
    const next = asset.words!.map((x, i) => (i === w.index ? { ...x, text } : x));
    // the word changes in its caption line; the lines themselves stay (re-splitting is 「重新生成字幕」)
    await useEditor.getState().edit([{ type: "updateAsset" as const, assetId: asset.id, patch: { words: next } }, ...captionTextOps(project, w, text)], tx("editor.transcript.editUndo", { from: w.word.text, to: text }));
  };

  if (!words.length && !items.length) {
    return (
      <div className="panel-empty">
        <I.text size={26} />
        {transcribing ? (
          <>
            <strong>{tx("editor.transcript.recognizing", { label: transcribing.label })}</strong>
            <ProgressLine value={transcribing.progress} label={transcribing.label} className="panel-line" />
            <span className="muted small">{transcribing.message ?? tx("editor.transcript.offlineNote")}</span>
          </>
        ) : untranscribed.length ? (
          <>
            <strong>{tx("editor.transcript.none")}</strong>
            <span className="muted small">{tx("editor.transcript.noneHint")}</span>
            <button className="btn primary" title={tx("editor.transcript.recognizeTip")} onClick={() => recognize(untranscribed.map((a) => a.id))}><I.wave size={15} />{tx("editor.transcript.recognize")}</button>
          </>
        ) : (
          <>
            <strong>{tx("editor.transcript.importFirst")}</strong>
            <span className="muted small">{tx("editor.transcript.importFirstHint")}</span>
          </>
        )}
      </div>
    );
  }

  const mutedSpeech = project.tracks.filter((t) => (t.kind === "video" || t.kind === "voice") && t.muted && t.clips.some((c) => c.assetId && project.assets.find((a) => a.id === c.assetId)?.words?.length));
  return (
    <div className="transcript">
      <div className="panel-bar">
        <button className={`btn sm ${cleanup ? "primary" : ""}`} disabled={Boolean(readOnly)} title={tipOr(readOnly, tx("editor.transcript.cleanup"), tx("editor.transcript.cleanupTip"))} onClick={() => setCleanup(!cleanup)}><I.wand size={14} />{tx("editor.transcript.cleanup")}</button>
        <RecognizeMenu project={project} busy={Boolean(transcribing)} />
        <span className="muted small">{tx("editor.transcript.sizeNote", { size })}</span>
        {transcribing && <span className="chip ai" title={transcribing.message}>{tx("editor.transcript.progressChip", { label: transcribing.label.replace(/文字$/, ""), pct: Math.round(transcribing.progress * 100) })}</span>}
        {fixedWords.length > 0 && !transcribing && (
          <button className="chip ai t-proof" title={tx("editor.transcript.proofChipTip", { list: places.slice(0, 12).map((p) => `${heardText(p)} → ${textOf(p)}`).join("\n"), more: places.length > 12 })} onClick={nextFixed}>
            <I.sparkle size={11} />{tx("editor.transcript.proofChip", { n: places.length })}
          </button>
        )}
      </div>
      {untranscribed.length > 0 && !transcribing && (
        <div className="t-warn t-pending" role="status">
          <I.wave size={14} />
          <span title={untranscribed.map((a) => a.name).join("\n")}>{tx("editor.transcript.pending", { n: untranscribed.length })}</span>
          <button className="btn sm" onClick={() => recognize(untranscribed.map((a) => a.id))}>{tx("editor.transcript.pendingGo")}</button>
        </div>
      )}
      {mutedSpeech.length > 0 && (
        <div className="t-warn" role="status">
          <I.mute size={14} />
          <span data-user-content>{tx("editor.transcript.muted", { names: mutedSpeech.map((t) => t.name) })}</span>
          <button className="btn sm" onClick={() => void edit(mutedSpeech.map((t) => ({ type: "updateTrack" as const, trackId: t.id, patch: { muted: false } })), tx("editor.transcript.unmute"))}>{tx("editor.transcript.unmute")}</button>
        </div>
      )}
      {cleanup && <CleanupReview onMarks={setMarks} onClose={() => { setCleanup(false); setMarks(new Map()); }} />}
      <div className="t-body" ref={bodyRef} onMouseUp={onMouseUp} onWheel={pauseFollow}>
        <p className="t-para">
          {items.map((it) => {
            if (it.type === "gap") {
              const said = joinWords(it.g.words.map((w) => w.text));
              const cut = textSize(said);
              const seam = joined.get(it.g.key);
              return (
                <span key={it.g.key} className={`t-gap ${seam ? "joined" : ""}`} title={said || tx("editor.transcript.gapFallback")} data-user-content={said ? "" : undefined}>
                  <s>{cut.n ? tx("editor.transcript.cutWords", { n: cut.n, words: cut.unit === "词" }) : tx("editor.transcript.cutDur", { dur: dur(it.g.end - it.g.start) })}</s>
                  {seam && <button className="t-restore t-listen" title={tx("editor.transcript.listenTip", { side: seam.side })} onClick={() => playSpan(useEditor, Math.max(0, seam.at - SEAM_LISTEN_US), seam.at + SEAM_LISTEN_US)}><I.volume size={12} />{tx("editor.transcript.listen")}</button>}
                  <button className="t-restore" aria-label={tx("editor.transcript.restoreAria")} title={tx("editor.transcript.restoreTip")} onClick={() => void restore(it.g.assetId, it.g.start, it.g.end)}><I.restore size={12} />{tx("editor.transcript.restore")}</button>
                </span>
              );
            }
            const { w, breakAfter, run } = it;
            const space = spaceBefore.has(w.key) ? " " : null;
            const mark = marks.get(`${w.assetId}:${w.index}`);
            const stale = staleAt.get(w.key);
            const asset = stale ? project.assets.find((a) => a.id === stale) : undefined;
            // a stretch of AI voiceover starts on its own line with a label; recorded speech after it starts a new line
            const lead = run ? <>{it !== items[0] && <span className="t-break" />}{run === "voiceover" && <span className="t-src" title={tx("editor.transcript.voiceoverTagTip")}>{tx("editor.transcript.voiceoverTag")}</span>}</> : null;
            const fixed = placeOf.get(w.key);
            if (editing?.key === w.key) {
              return (
                <span key={w.key}>
                  {space}{lead}
                  <input className="t-edit" autoFocus defaultValue={w.word.text} size={Math.max(2, w.word.text.length + 1)} onBlur={(e) => void saveWord(w, e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }} />
                  {fixed && <button className="btn sm ghost t-heard" data-user-content title={tx("editor.transcript.heardTip")} onMouseDown={(e) => e.preventDefault()} onClick={() => restoreHeard(fixed)}>{tx("editor.transcript.heardRevert", { heard: heardText(fixed) })}</button>}
                </span>
              );
            }
            return (
              <span key={w.key}>
                {space}{lead}
                <span data-k={w.key} data-user-content className={`t-w ${w.voiceover ? "vo" : ""} ${activeKey === w.key ? "now" : ""} ${mark ? `mark-${mark}` : ""} ${fixed ? "fixed" : ""}`} title={fixed ? tx("editor.transcript.fixedTip", { heard: heardText(fixed), fixed: textOf(fixed) }) : undefined} onClick={() => { if (getSelection()?.isCollapsed) seek(w.t0 + 1); }} onDoubleClick={() => startEdit(w)}>{w.word.text}</span>
                {asset && <StaleVoiceover project={project} asset={asset} setup={voiceSetup} />}
                {breakAfter && <span className="t-break" />}
              </span>
            );
          })}
        </p>
        {sel && (
          <div className="t-pop" ref={popRef} onMouseUp={(e) => e.stopPropagation()}>
            <span className="muted small">{tc(sel.words[0]!.t0)} · {sizeText(textOf(sel.words))}</span>
            <button className="btn sm danger" disabled={Boolean(readOnly)} title={tipOr(readOnly, tx("editor.transcript.delete"), tx("editor.transcript.deleteTip"))} onClick={() => void cutSelection()}><I.scissors size={13} />{tx("editor.transcript.delete")}</button>
            <button className="btn sm ai" title={tx("editor.transcript.askAiTip")} onClick={() => { onAsk(tx("editor.transcript.askQuote", { text: textOf(sel.words) })); setSel(null); }}><I.sparkle size={13} />{tx("editor.transcript.askAi")}</button>
          </div>
        )}
      </div>
    </div>
  );
}
