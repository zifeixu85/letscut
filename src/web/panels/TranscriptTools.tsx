import { useEffect, useRef, useState } from "react";
import { useLayer } from "../ui/layers.ts";
import { t as tx } from "../../core/i18n/index.ts";
import type { Asset, Project } from "../../core/model.ts";
import { captionFixOps, timelineFixes, wordChanges } from "../../core/proofread.ts";
import { isVoiceover, wordsFromScript } from "../../core/script-words.ts";
import { TRANSCRIBE_KIND, transcriptState, type TranscriptState } from "../../core/transcript-state.ts";
import { joinWords, textLang } from "../../core/word-text.ts";
import { I } from "../components/icons.tsx";
import { useLinePrice } from "../generate/useLinePrice.ts";
import { WINDOW_HINT } from "../generate/window.ts";
import { api, type VoiceSetup } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { tipOr } from "../lib/read-only.ts";
import { useJobs } from "../ui/useJobs.ts";
import { speakId, useVoiceLibrary, VoicePicker } from "../voices/index.ts";
import { revoicePrice, saidInstead, speakingAssets, voicePrice } from "./transcript-model.ts";

const stateText = (s: TranscriptState): string => tx(`editor.transcript.state.${s}`);

/** 「重新识别」: everything heard, or one file, recognized again (an AI voiceover is re-aligned to its script). */
export function RecognizeMenu({ project, busy }: { project: Project; busy: boolean }) {
  const toast = useEditor((s) => s.toast);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // Esc / a press outside close it; Esc stops here (src/web/ui/layers.ts), the clip selection stays
  useLayer(open, () => setOpen(false), ref, { outside: true });
  const list = speakingAssets(project);
  const go = (ids: string[]) => {
    setOpen(false);
    void api.transcribe(project.id, ids).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  };
  // recordings only: an AI voiceover's words are its script
  const recordings = list.filter((a) => !isVoiceover(a) && a.words?.length);
  const proofread = () => {
    setOpen(false);
    void api.proofread(project.id, recordings.map((a) => a.id)).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  };
  // one reading of where each file stands (src/core/transcript-state.ts): a file cut off by a restart is never shown as if it had no sound
  const recognition = useJobs(project.id, { kinds: [TRANSCRIBE_KIND] });
  const readOnly = useEditor((s) => s.readOnly);
  const state = (a: Asset) => (isVoiceover(a) ? tx("editor.transcript.state.voiceover") : stateText(transcriptState(a, recognition.list)));
  return (
    <div className="t-recog" ref={ref}>
      <button className="btn sm" disabled={busy || !list.length || Boolean(readOnly)} aria-haspopup="menu" aria-expanded={open} title={tipOr(readOnly, tx("editor.transcript.reRecognize"), tx("editor.transcript.reRecognizeTip"))} onClick={() => setOpen(!open)}><I.wave size={14} />{tx("editor.transcript.reRecognize")}</button>
      {open && (
        <div className="menu t-recog-menu" role="menu">
          <div className="menu-title">{tx("editor.transcript.reRecognize")}<span>{tx("editor.transcript.reRecognizeNote")}</span></div>
          <button role="menuitem" onClick={() => go(list.map((a) => a.id))}><I.wave size={14} /><span><b>{tx("editor.transcript.all", { n: list.length })}</b><em>{tx("editor.transcript.allNote")}</em></span></button>
          {recordings.length > 0 && <button role="menuitem" onClick={proofread}><I.sparkle size={14} /><span><b>{tx("editor.transcript.proofread")}</b><em>{tx("editor.transcript.proofreadNote")}</em></span></button>}
          {list.map((a) => (
            <button key={a.id} role="menuitem" onClick={() => go([a.id])}><span><b data-user-content>{a.name}</b><em>{state(a)}</em></span></button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 设置 › 配音's voices and default, read once there is something to re-read. */
export function useVoiceSetup(enabled: boolean): VoiceSetup | null {
  const [setup, setSetup] = useState<VoiceSetup | null>(null);
  useEffect(() => {
    if (!enabled || setup) return;
    api.voiceSetup().then(setSetup).catch(() => setSetup({ voices: [], defaultId: "", toolkit: { found: false, key: false } }));
  }, [enabled, setup]);
  return setup;
}

/**
 * After a voiceover's text was changed in the transcript, its sound still says the old words (改完问一句): read it again — the price is on the button, nothing is spent before the click — or keep the sound.
 */
export function StaleVoiceover({ project, asset, setup }: { project: Project; asset: Asset; setup: VoiceSetup | null }) {
  const edit = useEditor((s) => s.edit);
  const toast = useEditor((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const text = joinWords(asset.words!.map((w) => w.text));
  // "" = the default voice of 设置 › 配音; the price follows the voice picked
  const [picked, setPicked] = useState("");
  const lang = textLang(text);
  const lib = useVoiceLibrary(lang);
  const id = picked || setup?.defaultId || "";
  const voice = setup && id ? voicePrice(id, setup, lib.voices.platform?.find((v) => speakId(v.provider, v.id) === id)) : null;
  const clip = project.tracks.filter((t) => t.kind === "voice").flatMap((t) => t.clips).find((c) => c.assetId === asset.id);
  // the price stays on the button; a paid re-read outside the app window says where to click (配音确认卡)
  const price = useLinePrice(project.id, { text, voice: picked || undefined, replaceClipId: clip?.id });
  const redo = async () => {
    if (!clip) return;
    setBusy(true);
    try {
      const r = await api.revoice(project.id, clip.id, text, asset.name.replace(/^配音：/, "").replace(/\.wav$/, ""), picked || undefined);
      // the server still decides: a paid line it did not read now waits on a card
      if ((r as { card?: boolean }).card) {
        toast({ tone: "info", text: tx("editor.transcript.revoiceCard") });
        return;
      }
      const cost = { credits: r.costCredits || undefined, yuan: r.costYuan || undefined };
      // the track's name is the project's own (the default one is called 人声, a data name)
      toast({ tone: "info", text: r.overlapSeconds ? tx("editor.transcript.revoicedOverlap", { seconds: r.seconds, ...cost, overlap: r.overlapSeconds, track: r.track ?? "人声" }) : tx("editor.transcript.revoiced", { seconds: r.seconds, ...cost }) });
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  // the transcript (and the caption changed with it) back to what the voice says: free
  const restore = () => {
    const words = wordsFromScript(asset.code!, asset.words!, asset.duration);
    void edit([{ type: "updateAsset", assetId: asset.id, patch: { words } }, ...captionFixOps(project, timelineFixes(project, asset.id, wordChanges(asset.words!, words)))], tx("editor.transcript.restoreScript"));
  };
  return (
    <span className="t-stale" role="status">
      <I.volume size={13} />
      <span data-user-content>{tx("editor.transcript.staleNote", { said: saidInstead(asset) })}</span>
      <VoicePicker value={picked} onChange={setPicked} lang={lang} emptyLabel={tx("editor.transcript.defaultVoicePick")} compact disabled={busy} aria-label={tx("editor.transcript.voiceAria")} />
      {price.canClick
        ? <button className="btn sm primary" disabled={busy || !clip} title={voice ? tx("editor.transcript.revoiceTip", { name: voice.name }) : undefined} onClick={() => void redo()}>{busy ? tx("editor.transcript.revoicing") : tx("editor.transcript.revoice", { price: revoicePrice(voice, asset, text) })}</button>
        : <span className="gen-window"><I.lock size={12} />{WINDOW_HINT}</span>}
      <button className="btn sm ghost" disabled={busy} title={tx("editor.transcript.restoreScriptTip")} onClick={restore}>{tx("editor.transcript.restoreScript")}</button>
      <button className="btn sm ghost" disabled={busy} title={tx("editor.transcript.keepVoiceTip")} onClick={() => void edit([{ type: "updateAsset", assetId: asset.id, patch: { code: text } }], tx("editor.transcript.keepVoice"))}>{tx("editor.transcript.keepVoice")}</button>
    </span>
  );
}
