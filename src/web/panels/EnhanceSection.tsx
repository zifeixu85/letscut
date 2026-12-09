import { useEffect, useState } from "react";
import type { Asset, Clip } from "../../core/model.ts";
import { ProgressLine } from "../components/ProgressLine.tsx";
import { api, type Capabilities } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { Group } from "./InspectorGroup.tsx";
import { t } from "../../core/i18n/index.ts";

let caps: Promise<Capabilities> | null = null;
const loadCaps = () => (caps ??= api.capabilities().catch((e) => { caps = null; throw e; }));

const BACKGROUNDS = [
  { id: "", label: t("editor.enhance.bg.original"), hint: t("editor.enhance.bg.originalTip") },
  { id: "blur", label: t("editor.enhance.bg.blur"), hint: t("editor.enhance.bg.blurTip") },
  { id: "remove", label: t("editor.enhance.bg.remove"), hint: t("editor.enhance.bg.removeTip") },
  { id: "color", label: t("editor.enhance.bg.color"), hint: t("editor.enhance.bg.colorTip") },
] as const;

/** Voice cleanup, background and smooth slow motion for the selected clip's footage (processed on this Mac). */
export function EnhanceSection({ clip, asset }: { clip: Clip; asset: Asset }) {
  const project = useEditor((s) => s.project)!;
  const toast = useEditor((s) => s.toast);
  const busy = useEditor((s) => Object.values(s.jobs).find((j) => j.kind === "enhance" && j.status === "running"));
  const [have, setHave] = useState<Record<string, boolean> | null>(null);
  useEffect(() => { loadCaps().then((c) => setHave(Object.fromEntries(c.local.map((x) => [x.id, x.status === "ready"])))).catch(() => setHave({ voice: true })); }, []);

  const chain = asset.derivedFrom?.effects ?? [];
  const effect = (id: string) => chain.find((e) => e.id === id);
  const bg = (effect("background")?.params.mode as string | undefined) ?? "";
  const video = asset.kind === "video";
  const run = (effectId: string, params?: Record<string, unknown>, off = false) =>
    void api.enhance(project.id, clip.id, effectId, params, off).catch((e) => toast({ tone: "error", text: errText(e) }));

  if (!have) return null;
  const showVoice = asset.hasAudio && have.voice;
  const showBg = video && have.background;
  const showSmooth = video && have.smooth && (clip.speed < 1 || Boolean(effect("smooth")));
  const showPicture = video && have.faces;
  if (!showVoice && !showBg && !showSmooth && !showPicture) return null;
  const toggle = (id: string, label: string, hint: string, sub: string, params?: Record<string, unknown>) => (
    <label className="enhance-row" title={hint}>
      <span><b>{label}</b><small className="muted">{sub}</small></span>
      <input type="checkbox" role="switch" className="switch" checked={Boolean(effect(id))} disabled={Boolean(busy)} onChange={(e) => run(id, params, !e.target.checked)} />
    </label>
  );

  return (
    <Group title={t("editor.inspector.group.enhance")} note={t("editor.inspector.group.enhanceNote")}>
      {showVoice && (
        <label className="enhance-row" title={t("editor.enhance.voiceTip")}>
          <span><b>{t("editor.enhance.voice")}</b><small className="muted">{t("editor.enhance.voiceSub")}</small></span>
          <input type="checkbox" role="switch" className="switch" checked={Boolean(effect("voice"))} disabled={Boolean(busy)} onChange={(e) => run("voice", undefined, !e.target.checked)} />
        </label>
      )}
      {showBg && (
        <div className="enhance-row col">
          <span><b>{t("editor.enhance.bg")}</b><small className="muted">{t("editor.enhance.bgSub")}</small></span>
          <div className="seg sm" role="radiogroup" aria-label={t("editor.enhance.bg")}>
            {BACKGROUNDS.map((b) => (
              <button key={b.id} role="radio" aria-checked={bg === b.id} className={bg === b.id ? "on" : ""} title={b.hint} disabled={Boolean(busy)}
                onClick={() => { if (bg !== b.id) run("background", b.id ? { mode: b.id } : undefined, !b.id); }}>{b.label}</button>
            ))}
          </div>
        </div>
      )}
      {showSmooth && (
        <label className="enhance-row" title={t("editor.enhance.smoothTip")}>
          <span><b>{t("editor.enhance.smooth")}</b><small className="muted">{t("editor.enhance.smoothSub")}</small></span>
          <input type="checkbox" role="switch" className="switch" checked={Boolean(effect("smooth"))} disabled={Boolean(busy)} onChange={(e) => run("smooth", { factor: Math.min(4, Math.max(2, Math.round(1 / clip.speed))) }, !e.target.checked)} />
        </label>
      )}
      {showPicture && (
        <>
          {toggle("stabilize", t("editor.enhance.stabilize"), t("editor.enhance.stabilizeTip"), t("editor.enhance.stabilizeSub"))}
          {toggle("deflicker", t("editor.enhance.deflicker"), t("editor.enhance.deflickerTip"), t("editor.enhance.deflickerSub"))}
          {effect("mosaic")?.params.target === "box"
            ? toggle("mosaic", t("editor.enhance.mosaicBox"), t("editor.enhance.mosaicBoxTip"), t("editor.enhance.mosaicBoxSub"))
            : toggle("mosaic", t("editor.enhance.mosaicFaces"), t("editor.enhance.mosaicFacesTip"), t("editor.enhance.mosaicFacesSub"), { target: "faces" })}
        </>
      )}
      {busy && (
        <div className="enhance-busy" role="status">
          <span className="small">{busy.message ?? busy.label}</span>
          <ProgressLine value={busy.progress} label={busy.label} />
        </div>
      )}
    </Group>
  );
}
