import { useEffect, useRef } from "react";
import { I } from "../components/icons.tsx";
import type { ChatFlow } from "../lib/auto-flow.ts";
import { AgentModelPicker } from "../panels/AgentModelPicker.tsx";
import { MenuPick, type MenuOption } from "./MenuPick.tsx";
import { SIZE_OPTIONS } from "./plan.ts";
import type { StartBusy, StartState } from "./useStart.ts";
import { t } from "../../core/i18n/index.ts";

const FLOW_OPTIONS: ReadonlyArray<MenuOption<ChatFlow>> = [
  { id: "guided", label: t("start.guided"), note: t("start.guidedNote") },
  { id: "auto", label: t("start.auto"), note: t("start.autoNote") },
];

const KIND_LABEL = { video: t("start.kind.video"), audio: t("start.kind.audio"), image: t("start.kind.image"), file: t("start.kind.file") } as const;

const GO_TEXT: Record<Exclude<StartBusy, null>, string> = { pick: t("start.busy.pick"), locate: t("start.busy.locate"), create: t("start.busy.create") };

interface StartComposerProps {
  start: StartState;
  /** files are being dragged over the page */
  dragging: boolean;
}

/** The home page's chat box: say what video you want, attach files, pick how and how big, then 「开始」. */
export function StartComposer({ start, dragging }: StartComposerProps) {
  const { text, setText, files, removeFile, pickFiles, scene, setScene, flow, setFlow, size, setSize, explore, setExplore, busy, ready, begin } = start;
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const locked = busy === "create";

  return (
    <form className={`hs-composer ${dragging ? "over" : ""}`} aria-label={t("start.formLabel")} onSubmit={(e) => { e.preventDefault(); void begin(); }}>
      <label htmlFor="hs-ask" className="hs-sr">{t("start.askLabel")}</label>
      <textarea id="hs-ask" ref={input} rows={3} value={text} disabled={locked}
        placeholder={dragging ? t("start.placeholderDrop") : t("start.placeholder")}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void begin(); }
        }} />

      {(scene || files.length > 0) && (
        <div className="hs-files" aria-label={t("start.attachments")}>
          {scene && (
            <span className="hs-file scene" title={t("start.sceneTip", { name: scene.name })}>
              <span>{t("start.sceneUse", { name: scene.name })}</span>
              <button type="button" className="icon-btn ghost" aria-label={t("start.sceneDrop")} title={t("start.sceneDrop")} disabled={locked} onClick={() => setScene(null)}><I.close size={12} /></button>
            </span>
          )}
          {files.map((f) => (
            <span key={f.key} className="hs-file" title={f.path ? t("start.fileReadOnly", { path: f.path }) : f.status === "locating" ? t("start.fileLocating") : t("start.fileUpload")}>
              <em>{KIND_LABEL[f.kind]}</em><span data-user-content>{f.name}</span>
              {f.status === "locating" && <i className="spin" aria-label={t("start.locating")} />}
              <button type="button" className="icon-btn ghost" aria-label={t("start.removeFile", { name: f.name })} title={t("start.remove")} disabled={locked} onClick={() => removeFile(f.key)}><I.close size={12} /></button>
            </span>
          ))}
        </div>
      )}

      <div className="hs-foot">
        <button type="button" className="hs-attach" disabled={busy !== null} onClick={() => void pickFiles()}
          title={t("start.attachTip")}>
          <I.clip size={15} />{t("start.attach")}
        </button>
        <MenuPick value={flow} options={FLOW_OPTIONS} onPick={setFlow} title={t("start.flowTip")} disabled={locked} />
        <MenuPick prefix={t("start.size")} value={size} options={SIZE_OPTIONS} onPick={setSize} title={t("start.sizeTip")} disabled={locked} />
        <button type="button" className={`hs-attach hs-explore${explore ? " on" : ""}`} aria-pressed={explore} disabled={locked} onClick={() => setExplore(!explore)}
          title={t("start.exploreTip")}>
          <I.layout size={15} />{t("start.explore")}
        </button>
        <span className="hs-sp" />
        <AgentModelPicker agent={start.agent} model={start.model} models={start.models} runtimes={start.runtimes} onPick={start.pickModel} />
        <button type="submit" className="btn primary hs-go" disabled={!ready || busy !== null}
          title={ready ? t("start.goTip") : t("start.goNeedsInput")}>
          {busy ? <><i className="spin" />{GO_TEXT[busy]}</> : <>{flow === "auto" ? <I.bolt size={14} /> : <I.send size={14} />}{t("start.go")}</>}
        </button>
      </div>
    </form>
  );
}
