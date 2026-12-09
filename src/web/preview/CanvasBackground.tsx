import { useEditor } from "../lib/store.ts";
import { ColourInput } from "./ColourInput.tsx";
import { t } from "../../core/i18n/index.ts";

const CHOICES = [
  { id: "#000000", name: t("editor.canvas.bg.black"), tip: t("editor.canvas.bg.blackTip") },
  { id: "#FFFFFF", name: t("editor.canvas.bg.white"), tip: t("editor.canvas.bg.whiteTip") },
] as const;

/**
 * 画布背景: the colour where no picture covers the canvas (black unless chosen), the same in the preview, the export
 * and the 剪映 draft. In the inspector when nothing is selected.
 */
export function CanvasBackground() {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const now = (project.settings.background ?? "#000000").toUpperCase();
  const custom = !CHOICES.some((c) => c.id === now);
  const set = (colour: string, name: string) => { if (colour.toUpperCase() !== now) void edit([{ type: "updateSettings", patch: { background: colour.toUpperCase() } }], t("editor.canvas.bg.undo", { name })); };
  return (
    <section className="vz-canvas-bg" aria-label={t("editor.canvas.bg.title")}>
      <h4>{t("editor.canvas.bg.title")} <span className="muted small">{t("editor.canvas.bg.hint")}</span></h4>
      <div className="vz-canvas-choices" role="radiogroup" aria-label={t("editor.canvas.bg.title")}>
        {CHOICES.map((c) => (
          <button key={c.id} type="button" role="radio" aria-checked={now === c.id} className={`vz-canvas-chip ${now === c.id ? "on" : ""}`} title={c.tip} onClick={() => set(c.id, c.tip)}>
            <i style={{ background: c.id }} />{c.name}
          </button>
        ))}
        <label className={`vz-canvas-chip ${custom ? "on" : ""}`} title={t("editor.canvas.bg.customTip")}>
          <i style={custom ? { background: now } : { outline: "1px dashed var(--line-strong)", outlineOffset: -1 }} />{t("editor.canvas.bg.custom")}
          <ColourInput label={t("editor.canvas.bg.customLabel")} value={custom ? now : "#1F3A5F"} onCommit={(v) => set(v, t("editor.canvas.bg.customTip"))} />
        </label>
      </div>
    </section>
  );
}
