import { useEffect, useRef, useState } from "react";
import { t as tr } from "../../core/i18n/index.ts";
import { READ_ALOUD, RECORDING_TIPS } from "../../server/voices/read-aloud.ts";
import { vapi, type Recording } from "./api.ts";
import { LEGACY_OWNER_ME } from "../../core/voice-markers.ts";
import { fail, mmss, notify, Spinner, tip, Vi } from "./ui.tsx";

/**
 * Record a voice to clone, in the window: read the text aloud after a 3-second countdown, watch the level, pause,
 * listen back, record again. The microphone's own clean-up (echo cancelling, noise suppression, automatic gain) is
 * off: the service clones the voice as it really sounds. The take stays on this Mac (我的录音) until a clone.
 */

type Phase = "idle" | "starting" | "count" | "rec" | "paused" | "done" | "saving";
interface Take { blob: Blob; url: string; seconds: number }
interface Rig { stream: MediaStream; ctx: AudioContext; analyser: AnalyserNode; raf: number; chunks: Float32Array[]; samples: number; capturing: boolean }

/** Longest take: cloning reads five minutes at most. */
const MAX_SECONDS = 300;

/** Hands every block of microphone samples to the page. */
const TAP = `class Tap extends AudioWorkletProcessor { process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; } } registerProcessor("aicut-tap", Tap);`;

/** 16-bit mono wav of the captured blocks. */
function toWav(chunks: readonly Float32Array[], rate: number): Blob {
  const n = chunks.reduce((sum, c) => sum + c.length, 0);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + n * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, n * 2, true);
  let at = 44;
  for (const c of chunks) for (const v of c) { view.setInt16(at, Math.round(Math.max(-1, Math.min(1, v)) * 32767), true); at += 2; }
  return new Blob([view.buffer], { type: "audio/wav" });
}

/** the owner a take starts with: the user's own voice (older recordings are filed under the Chinese word) */
const isMe = (owner: string): boolean => owner === tr("voices.me") || owner === LEGACY_OWNER_ME;

function micError(e: unknown): string {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return tr("voices.micDenied");
  if (name === "NotFoundError") return tr("voices.micNone");
  if (name === "NotReadableError") return tr("voices.micBusy");
  return tr("voices.micOpenFailed", { why: e instanceof Error ? e.message : String(e) });
}

export function Recorder({ onSaved, onCancel }: { onSaved: (r: Recording) => void; onCancel: () => void }) {
  const [lang, setLang] = useState<"zh" | "en">("zh");
  const [phase, setPhase] = useState<Phase>("idle");
  const [count, setCount] = useState(3);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [clipped, setClipped] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [name, setName] = useState("");
  const [owner, setOwner] = useState(tr("voices.me"));
  const [error, setError] = useState<string | null>(null);
  const rig = useRef<Rig | null>(null);
  const timers = useRef<number[]>([]);
  const script = READ_ALOUD.find((r) => r.lang === lang)!;

  const release = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    const r = rig.current;
    if (!r) return;
    cancelAnimationFrame(r.raf);
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx.close().catch(() => {});
    rig.current = null;
    setLevel(0);
  };
  useEffect(() => () => release(), []);
  useEffect(() => () => { if (take) URL.revokeObjectURL(take.url); }, [take]);

  const finish = () => {
    const r = rig.current;
    if (!r) return;
    r.capturing = false;
    const rate = r.ctx.sampleRate;
    const blob = toWav(r.chunks, rate);
    const length = r.samples / rate;
    release();
    setTake({ blob, url: URL.createObjectURL(blob), seconds: length });
    setName((n) => n || tr("voices.takeName", { who: isMe(owner) ? tr("voices.myVoice") : owner, script: script.name }));
    setPhase("done");
  };

  const start = async () => {
    setError(null);
    setClipped(0);
    setSeconds(0);
    if (!navigator.mediaDevices?.getUserMedia) { setError(tr("voices.micUnavailable")); return; }
    setPhase("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const ctx = new AudioContext();
      const url = URL.createObjectURL(new Blob([TAP], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      const tap = new AudioWorkletNode(ctx, "aicut-tap");
      const r: Rig = { stream, ctx, analyser, raf: 0, chunks: [], samples: 0, capturing: false };
      tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (!r.capturing) return;
        r.chunks.push(e.data);
        r.samples += e.data.length;
        let peak = 0;
        for (const v of e.data) peak = Math.max(peak, Math.abs(v));
        if (peak >= 0.99) setClipped((n) => n + 1);
      };
      source.connect(analyser);
      source.connect(tap);
      // the tap only runs while it reaches the output; it writes nothing, so nothing is heard
      tap.connect(ctx.destination);
      rig.current = r;
      const buf = new Float32Array(analyser.fftSize);
      const tick = () => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        const db = 10 * Math.log10(sum / buf.length + 1e-12);
        setLevel(Math.max(0, Math.min(1, (db + 60) / 60)));
        const s = r.samples / ctx.sampleRate;
        setSeconds(s);
        if (r.capturing && s >= MAX_SECONDS) { finish(); return; }
        r.raf = requestAnimationFrame(tick);
      };
      tick();
      // 3, 2, 1: the level already shows, so a voice too quiet or too loud is seen before the take begins
      setPhase("count");
      setCount(3);
      timers.current = [1, 2, 3].map((i) => window.setTimeout(() => {
        if (i < 3) { setCount(3 - i); return; }
        r.capturing = true;
        setPhase("rec");
      }, i * 1000));
    } catch (e) {
      release();
      setPhase("idle");
      setError(micError(e));
    }
  };

  const pause = () => { if (rig.current) { rig.current.capturing = false; setPhase("paused"); } };
  const resume = () => { if (rig.current) { rig.current.capturing = true; setPhase("rec"); } };
  const again = () => { setTake(null); setPhase("idle"); };
  const save = async () => {
    if (!take) return;
    setPhase("saving");
    try {
      const rec = await vapi.saveRecording(take.blob, { filename: "recording.wav", name: name.trim() || undefined, owner: owner.trim(), lang, source: "mic" });
      notify(rec.checks.length ? "info" : "ok", rec.checks.length ? tr("voices.savedWarnRerecord", { name: rec.name, n: rec.checks.length }) : tr("voices.saved", { name: rec.name }));
      setTake(null);
      setPhase("idle");
      onSaved(rec);
    } catch (e) {
      fail(e);
      setPhase("done");
    }
  };

  const live = phase === "count" || phase === "rec" || phase === "paused";
  return (
    <section className="vh-recorder">
      <header className="row">
        <b>{tr("voices.recordAVoice")}</b>
        <div className="seg" role="group" aria-label={tr("voices.scriptLangAria")}>
          {READ_ALOUD.map((r) => <button key={r.lang} className={lang === r.lang ? "on" : ""} disabled={live} onClick={() => setLang(r.lang)} {...tip(tr("voices.scriptTip", { name: r.name }), tr(r.lang === "en" ? "voices.scriptEnDesc" : "voices.scriptZhDesc"))}>{r.name}</button>)}
        </div>
        <span className="spacer" />
        <button className="btn sm ghost" disabled={live || phase === "saving"} onClick={onCancel}>{tr("voices.hide")}</button>
      </header>
      <ul className="vh-tips">{RECORDING_TIPS.map((tipText) => <li key={tipText}>{tipText}</li>)}</ul>
      <div className={`vh-script ${phase === "rec" ? "live" : ""}`} lang={lang === "zh" ? "zh-CN" : "en"}>
        {script.text.split("\n\n").map((p, i) => <p key={i}>{p}</p>)}
      </div>

      <div className="vh-recbar">
        <div className={`vh-meter ${clipped ? "clip" : ""}`} role="meter" aria-label={tr("voices.levelAria")} aria-valuemin={0} aria-valuemax={1} aria-valuenow={level}>
          <i style={{ transform: `scaleX(${level})` }} />
        </div>
        <span className="vh-rectime">
          {phase === "count" ? <b className="vh-count-down">{count}</b> : mmss(take ? take.seconds : seconds)}
          <small>{phase === "rec" ? tr("voices.stateRecording") : phase === "paused" ? tr("voices.statePaused") : take ? tr("voices.stateRecorded") : tr("voices.stateSuggest")}</small>
        </span>
      </div>
      {clipped > 0 && live && <p className="vh-hint warn">{tr("voices.clippingWarn")}</p>}
      {error && <p className="vh-hint warn">{error}</p>}

      {!take ? (
        <div className="row">
          {(phase === "idle" || phase === "starting") && <button className="btn primary" disabled={phase === "starting"} onClick={() => void start()} {...tip(tr("voices.startRecording"), tr("voices.startRecordingDesc"))}>{phase === "starting" ? <Spinner size={13} /> : <Vi.mic size={14} />}{tr("voices.startRecording")}</button>}
          {phase === "rec" && <button className="btn" onClick={pause}><Vi.pause size={13} />{tr("voices.pause")}</button>}
          {phase === "paused" && <button className="btn" onClick={resume}><Vi.play size={13} />{tr("voices.resume")}</button>}
          {(phase === "rec" || phase === "paused") && <button className="btn primary" onClick={finish} disabled={seconds < 1}><Vi.ok size={14} />{tr("voices.finishRecording")}</button>}
          {phase === "count" && <button className="btn ghost" onClick={() => { release(); setPhase("idle"); }}>{tr("voices.cancel")}</button>}
        </div>
      ) : (
        <div className="vh-take">
          <audio src={take.url} controls />
          {take.seconds < 30 && <p className="vh-hint warn">{tr("voices.tooShort", { seconds: Math.floor(take.seconds) })}</p>}
          <div className="vh-fields">
            <label><span>{tr("voices.name")}</span><input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("voices.takeNamePh")} /></label>
            <label><span>{tr("voices.whoseVoice")}</span><input className="field" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={tr("voices.ownerPhTake")} /></label>
          </div>
          <div className="row">
            <button className="btn primary" disabled={phase === "saving"} onClick={() => void save()} {...tip(tr("voices.saveToRecordings"), tr("voices.saveTakeDesc"))}>{phase === "saving" ? <Spinner size={13} /> : <Vi.ok size={14} />}{tr("voices.saveToRecordings")}</button>
            <button className="btn ghost" disabled={phase === "saving"} onClick={again}><Vi.refresh size={13} />{tr("voices.recordAgain")}</button>
          </div>
        </div>
      )}
    </section>
  );
}
