import { useEffect, useState } from "react";
import { MUSIC_STYLES, SFX_TYPES } from "../../core/styles.ts";
import { textLang } from "../../core/word-text.ts";
import { I } from "../components/icons.tsx";
import { useLinePrice } from "../generate/useLinePrice.ts";
import { WINDOW_HINT } from "../generate/window.ts";
import { api } from "../lib/api.ts";
import { errText, tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { refOf, VoicePicker, type VoiceInfo } from "../voices/index.ts";
import { t } from "../../core/i18n/index.ts";

type Mode = "music" | "sfx" | "voice";
const RATES = [{ id: 170, name: t("editor.audio.ai.rateSlow") }, { id: 200, name: t("editor.audio.ai.rateNormal") }, { id: 235, name: t("editor.audio.ai.rateFast") }];

/** What reading with the voice costs and where the text goes, for the line under the 「配音」 box. */
function voiceNote(provider: string | null, info: VoiceInfo | undefined): string {
  if (provider === "app") return t("editor.audio.ai.noteApp");
  if (provider === "platform") return t("editor.audio.ai.notePlatform", { abroad: Boolean(info?.abroad) });
  return provider === "macos" ? t("editor.audio.ai.noteMac") : "";
}

/**
 * Generate sound with AI: music and sound effects are composed by the local AI (it writes a synth program), so there
 * are no rights issues; voiceover is read with any voice of 设置 › 配音 (the default unless one is picked here).
 */
export function AiAudio() {
  const project = useEditor((s) => s.project)!;
  const playhead = useEditor((s) => s.playhead);
  const surface = useEditor((s) => s.surface);
  const toast = useEditor((s) => s.toast);
  const [mode, setMode] = useState<Mode>("music");
  const [music, setMusic] = useState<string>("auto");
  const [length, setLength] = useState<"full" | "30" | "15">("full");
  const [sfx, setSfx] = useState<string[]>([]);
  const [where, setWhere] = useState<"playhead" | "ai">("playhead");
  const [text, setText] = useState("");
  // "" = the default voice of 设置 › 配音
  const [voice, setVoice] = useState("");
  const [info, setInfo] = useState<VoiceInfo>();
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [rate, setRate] = useState(200);
  const [busy, setBusy] = useState(false);
  // the price is on the button; a paid line outside the app window only makes a card, so it says where to go (配音确认卡)
  const price = useLinePrice(project.id, { text: mode === "voice" ? text : "", voice: voice || undefined, rate });
  const using = voice || defaultId || "";
  const provider = using ? refOf(using).provider : null;

  useEffect(() => {
    if (mode !== "voice" || defaultId !== null) return;
    api.voiceSetup().then((s) => setDefaultId(s.defaultId)).catch(() => setDefaultId(""));
  }, [mode, defaultId]);

  /** hand a request to the AI (in the app's chat; inside Codex the user asks there) */
  const askAi = async (message: string) => {
    if (surface !== "app") {
      try { await navigator.clipboard.writeText(message); } catch { /* ignore */ }
      toast({ tone: "info", text: t("editor.audio.ai.copied") });
      return;
    }
    try {
      const r = await api.send(project.id, message);
      toast({ tone: "ai", text: "queued" in r ? t("editor.audio.ai.queued") : t("editor.audio.ai.handed") });
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const genMusic = () => {
    const s = MUSIC_STYLES.find((m) => m.id === music);
    const full = length === "full";
    const at = tc(playhead);
    if (s) void askAi(full ? t("editor.audio.ai.askMusicFull", { name: s.name, hint: s.hint, bpm: s.bpm }) : t("editor.audio.ai.askMusicTimed", { name: s.name, hint: s.hint, bpm: s.bpm, n: Number(length), at }));
    else void askAi(full ? t("editor.audio.ai.askMusicAutoFull") : t("editor.audio.ai.askMusicAutoTimed", { n: Number(length), at }));
  };
  const genSfx = () => {
    const names = SFX_TYPES.filter((x) => sfx.includes(x.id)).map((x) => x.name);
    const at = tc(playhead);
    if (where === "playhead") void askAi(names.length > 1 ? t("editor.audio.ai.askSfxAtMany", { at, names }) : names.length ? t("editor.audio.ai.askSfxAtOne", { at, name: names[0]! }) : t("editor.audio.ai.askSfxAtAuto", { at }));
    else void askAi(names.length ? t("editor.audio.ai.askSfxSpread", { names }) : t("editor.audio.ai.askSfxSpreadAuto"));
  };
  const genVoice = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await api.voiceover(project.id, text.trim(), playhead / 1e6, voice || undefined, rate);
      // the server still decides: a paid line it did not read now waits on a card
      if ((r as { card?: boolean }).card) {
        toast({ tone: "info", text: t("editor.audio.ai.voiceCard") });
        return;
      }
      const at = tc(playhead);
      toast({ tone: "info", text: r.costCredits ? t("editor.audio.ai.voiceAddedCredits", { at, seconds: r.seconds, credits: r.costCredits }) : r.costYuan ? t("editor.audio.ai.voiceAddedYuan", { at, seconds: r.seconds, yuan: r.costYuan }) : t("editor.audio.ai.voiceAdded", { at, seconds: r.seconds }) });
      setText("");
    } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setBusy(false); }
  };

  return (
    <section className="ai-audio" aria-label={t("editor.audio.ai.title")}>
      <div className="ai-audio-head">
        <span><I.sparkle size={13} />{t("editor.audio.ai.title")}</span>
        <div className="tabs" role="tablist" aria-label={t("editor.audio.ai.modeAria")}>
          {(["music", "sfx", "voice"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>{m === "music" ? t("editor.audio.ai.tabMusic") : m === "sfx" ? t("editor.audio.cat.sfx") : t("editor.media.role.voice")}</button>
          ))}
        </div>
      </div>

      {mode === "music" && (
        <>
          <div className="style-chips" role="radiogroup" aria-label={t("editor.audio.ai.styleAria")}>
            <button role="radio" aria-checked={music === "auto"} className={`ui-pick ${music === "auto" ? "on" : ""}`} onClick={() => setMusic("auto")} title={t("editor.audio.ai.autoTip")}><b>{t("editor.audio.ai.auto")}</b><span>{t("editor.audio.ai.autoSub")}</span></button>
            {MUSIC_STYLES.map((m) => (
              <button key={m.id} role="radio" aria-checked={music === m.id} className={`ui-pick ${music === m.id ? "on" : ""}`} onClick={() => setMusic(m.id)} title={t("editor.audio.ai.styleTip", { name: m.name, hint: m.hint, bpm: m.bpm })}><b>{m.name}</b><span>{m.hint}</span></button>
            ))}
          </div>
          <div className="ai-audio-foot">
            <div className="seg sm">
              {([["full", t("editor.audio.ai.lenFull")], ["30", t("editor.audio.ai.seconds", { n: 30 })], ["15", t("editor.audio.ai.seconds", { n: 15 })]] as const).map(([k, l]) => <button key={k} className={length === k ? "on" : ""} onClick={() => setLength(k)}>{l}</button>)}
            </div>
            <button className="btn sm ai" onClick={genMusic} title={t("editor.audio.ai.genMusicTip")}><I.music size={13} />{t("editor.audio.ai.genMusic")}</button>
          </div>
        </>
      )}

      {mode === "sfx" && (
        <>
          <div className="style-chips" aria-label={t("editor.audio.ai.sfxAria")}>
            {SFX_TYPES.map((x) => (
              <button key={x.id} aria-pressed={sfx.includes(x.id)} className={`ui-pick ${sfx.includes(x.id) ? "on" : ""}`} onClick={() => setSfx((s) => (s.includes(x.id) ? s.filter((y) => y !== x.id) : [...s, x.id]))} title={t("editor.audio.ai.sfxTip", { name: x.name, use: x.use })}><b>{x.name}</b><span>{x.use}</span></button>
            ))}
          </div>
          <div className="ai-audio-foot">
            <div className="seg sm">
              <button className={where === "playhead" ? "on" : ""} onClick={() => setWhere("playhead")}>{t("editor.audio.ai.at", { at: tc(playhead) })}</button>
              <button className={where === "ai" ? "on" : ""} onClick={() => setWhere("ai")}>{t("editor.audio.ai.findSpot")}</button>
            </div>
            <button className="btn sm ai" onClick={genSfx} title={t("editor.audio.ai.genSfxTip")}><I.wave size={13} />{t("editor.audio.ai.genSfx")}</button>
          </div>
        </>
      )}

      {mode === "voice" && (
        <>
          <textarea className="field ai-voice-text" rows={3} maxLength={4000} placeholder={t("editor.audio.ai.voicePlaceholder")} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="ai-audio-foot">
            <VoicePicker value={voice} onChange={(id, v) => { setVoice(id); setInfo(v); }} lang={textLang(text)} emptyLabel={t("editor.audio.ai.defaultVoice")} compact />
            {provider === "macos" && (
              <select className="field sm" value={rate} onChange={(e) => setRate(Number(e.target.value))} aria-label={t("editor.audio.ai.rateAria")}>
                {RATES.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            )}
            {price.canClick
              ? <button className="btn sm ai" disabled={busy || !text.trim()} title={t("editor.audio.ai.at", { at: tc(playhead) })} onClick={() => void genVoice()}>{busy ? <i className="spin" /> : <I.wave size={13} />}{t("editor.media.role.voice")}{price.label ? ` · ${price.label}` : ""}</button>
              : <span className="gen-window"><I.lock size={12} />{WINDOW_HINT}</span>}
          </div>
          <p className="muted small">{t("editor.audio.ai.voiceLine", { note: voiceNote(provider, voice ? info : undefined) })}</p>
        </>
      )}
    </section>
  );
}
