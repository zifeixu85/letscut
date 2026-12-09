import { useEffect, useState } from "react";
import { bitrateFor, DEFAULT_EXPORT, estimateBytes, FRAME_RATES, outputSize, RESOLUTIONS, type ExportVideo } from "../../core/export-video.ts";
import { api } from "../lib/api.ts";
import { bytes, errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import type { CheckupReport } from "../../core/checkup/model.ts";
import { ExportCheck } from "./ExportCheck.tsx";
import { noteSeen } from "./ExportPanel.tsx";
import { I } from "./icons.tsx";
import { Modal } from "./Modal.tsx";
import { t } from "../../core/i18n/index.ts";

const RES_LABEL: Record<number, string> = { 480: "480P", 720: "720P", 1080: "1080P", 1440: "2K", 2160: "4K" };
const QUALITY: Array<[ExportVideo["quality"], string]> = [["low", t("exporting.q.low")], ["recommended", t("exporting.q.recommended")], ["high", t("exporting.q.high")]];

/** 「1080P · 推荐 · H.264 · MP4」 */
export function exportSummary(v: ExportVideo, canvas: { width: number; height: number }, fps: number): string {
  const short = v.resolution ?? Math.min(canvas.width, canvas.height);
  return [RES_LABEL[short] ?? `${short}P`, QUALITY.find(([q]) => q === v.quality)?.[1] ?? t("exporting.q.recommended"), `${v.fps ?? fps}fps`, v.codec === "hevc" ? "HEVC" : "H.264", v.format.toUpperCase()].join(" · ");
}

interface OptionsProps {
  value: ExportVideo;
  onChange: (v: ExportVideo) => void;
  /** the project's canvas and frame rate, for 「原始」 marks and the estimate (none on the settings page) */
  canvas?: { width: number; height: number };
  fps?: number;
  /** seconds, for the size estimate */
  duration?: number;
}

/** The 剪映-style choices: 分辨率, 清晰度 (bitrate), 帧率, 编码, 格式. */
export function ExportOptions({ value, onChange, canvas, fps, duration }: OptionsProps) {
  const set = (patch: Partial<ExportVideo>) => onChange({ ...value, ...patch });
  const nativeShort = canvas ? Math.min(canvas.width, canvas.height) : undefined;
  const short = value.resolution ?? nativeShort;
  const size = canvas ? outputSize(canvas, value.resolution) : undefined;
  const rate = size ? bitrateFor(size.width, size.height, value.fps ?? fps ?? 30, value.quality, value.codec) : undefined;
  const row = (label: string, body: React.ReactNode, hint?: string) => (
    <div className="xo-row"><span className="xo-label">{label}</span><div className="xo-body">{body}{hint && <em className="xo-hint">{hint}</em>}</div></div>
  );
  const seg = <T extends string | number>(items: Array<[T, string, string?]>, current: T | undefined, pick: (v: T) => void, label: string) => (
    <div className="seg" role="radiogroup" aria-label={label}>
      {items.map(([v, text, title]) => <button key={String(v)} role="radio" aria-checked={current === v} className={current === v ? "on" : ""} title={title} onClick={() => pick(v)}>{text}</button>)}
    </div>
  );
  return (
    <div className="xo">
      {row(t("exporting.resolution"), seg(RESOLUTIONS.map((r) => [r, r === nativeShort ? t("exporting.original", { label: RES_LABEL[r]! }) : RES_LABEL[r]!, r > (nativeShort ?? 0) && nativeShort ? t("exporting.upscaleTip") : undefined] as [number, string, string?]), short, (r) => set({ resolution: canvas && r === nativeShort ? undefined : r }), t("exporting.resolution")),
        size ? `${size.width}×${size.height}` : t("exporting.resolutionHint"))}
      {row(t("exporting.quality"), seg(QUALITY.map(([q, text]) => [q, text, q === "low" ? t("exporting.qTip.low") : q === "high" ? t("exporting.qTip.high") : t("exporting.qTip.recommended")] as [ExportVideo["quality"], string, string]), value.quality, (q) => set({ quality: q }), t("exporting.quality")),
        rate ? t("exporting.bitrate", { n: (rate / 1e6).toFixed(1) }) : undefined)}
      {row(t("exporting.fps"), seg(FRAME_RATES.map((f) => [f, f === fps ? t("exporting.original", { label: String(f) }) : String(f)] as [number, string]), value.fps ?? fps, (f) => set({ fps: fps && f === fps ? undefined : f }), t("exporting.fps")), fps ? undefined : t("exporting.fpsHint"))}
      {row(t("exporting.codec"), seg([["h264", "H.264", t("exporting.h264Tip")], ["hevc", "HEVC", t("exporting.hevcTip")]], value.codec, (c) => set({ codec: c }), t("exporting.codec")))}
      {row(t("exporting.format"), seg([["mp4", "MP4", t("exporting.mp4Tip")], ["mov", "MOV", t("exporting.movTip")]], value.format, (f) => set({ format: f }), t("exporting.format")))}
      {canvas && duration !== undefined && size && (
        <p className="xo-estimate">{t("exporting.estimate", { size: bytes(estimateBytes(size.width, size.height, value.fps ?? fps ?? 30, value.quality, value.codec, duration)), w: size.width, h: size.height })}</p>
      )}
    </div>
  );
}

/** 「导出成片」: pick the settings (remembered as the defaults), then export to the export folder. */
export function ExportDialog({ onClose, onExport }: { onClose: () => void; onExport: (video: ExportVideo) => void }) {
  const project = useEditor((s) => s.project)!;
  const toast = useEditor((s) => s.toast);
  const [value, setValue] = useState<ExportVideo | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckupReport | null>(null);
  useEffect(() => {
    api.settings().then((s) => setValue({ ...DEFAULT_EXPORT, ...s.exportVideo })).catch(() => setValue(DEFAULT_EXPORT));
    api.exportFolder().then((f) => setFolder(f.path.replace(/^\/Users\/[^/]+/, "~"))).catch(() => {});
  }, []);
  const duration = project.tracks.reduce((end, tr) => Math.max(end, ...tr.clips.map((c) => c.start + c.duration)), 0) / 1e6;
  const go = async () => {
    if (!value) return;
    // the choices become the defaults for the next export (Settings › 导出与剪映 shows them)
    await api.saveSettings({ exportVideo: value }).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
    // what was shown here is not repeated when the export ends
    noteSeen(project.id, check?.must ?? []);
    onExport(value);
    onClose();
  };
  return (
    <Modal title={t("exporting.title")} onClose={onClose} width={560}>
      {!value ? <div className="skeleton-row" /> : (
        <div className="export-dialog">
          <ExportOptions value={value} onChange={setValue} canvas={project.settings} fps={project.settings.fps} duration={duration} />
          <p className="xo-where"><I.folder size={13} />{t("exporting.saveTo", { folder: folder ?? t("exporting.folderFallback") })}<span>{t("exporting.changeIn")}</span></p>
          <ExportCheck onReport={setCheck} onLeave={onClose} />
          <div className="modal-actions">
            <button className="btn ghost" onClick={onClose}>{t("common.cancel")}</button>
            <button className="btn primary" onClick={() => void go()}><I.download size={14} />{check?.must.length ? t("exporting.exportAnyway") : t("exporting.export")}</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
