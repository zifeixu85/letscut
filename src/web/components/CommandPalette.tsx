import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { useEditor, type LeftExtra } from "../lib/store.ts";
import { openTalking } from "../preview/talkTask.ts";
import { I } from "./icons.tsx";

export interface Command { id: string; title: string; hint?: string; keys?: string; run: () => void }

interface Props { commands: Command[]; onClose: () => void; onAsk?: (text: string) => void }

export function CommandPalette({ commands, onClose, onAsk }: Props) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const surface = useEditor((s) => s.surface);
  const projectId = useEditor((s) => s.projectId);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const tab = (leftTab: LeftExtra) => () => useEditor.getState().setLeftTab(leftTab);
    const all = projectId ? [
      ...commands,
      { id: "talking-photo", title: t("editor.shell.palette.talkingPhoto"), hint: t("editor.shell.palette.talkingPhotoHint"), run: () => void openTalking(projectId) },
      { id: "left-digital", title: t("editor.shell.palette.digital"), hint: t("editor.shell.palette.digitalHint"), run: tab("digital") },
      { id: "left-package", title: t("editor.shell.palette.package"), hint: t("editor.shell.palette.packageHint"), run: tab("package") },
      { id: "left-transitions", title: t("editor.shell.palette.transitions"), hint: t("editor.shell.palette.transitionsHint"), run: tab("transitions") },
    ] : commands;
    const hits = needle ? all.filter((c) => `${c.title}${c.hint ?? ""}`.toLowerCase().includes(needle)) : all;
    const out: Command[] = [...hits];
    if (needle && onAsk && surface === "app") out.push({ id: "ask", title: t("editor.shell.palette.ask", { q: q.trim() }), hint: t("editor.shell.palette.askHint"), run: () => onAsk(q.trim()) });
    return out;
  }, [q, commands, onAsk, surface, projectId]);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => setIdx(0), [q]);

  const runAt = (i: number) => {
    const c = list[i];
    if (!c) return;
    onClose();
    c.run();
  };

  return (
    <div className="modal-scrim top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-label={t("editor.shell.palette.title")}>
        <label className="palette-input">
          <I.search size={16} />
          <input ref={inputRef} value={q} placeholder={surface === "app" ? t("editor.shell.palette.placeholderApp") : t("editor.shell.palette.placeholder")} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              if (e.key === "Enter" && !e.nativeEvent.isComposing) runAt(idx);
            }} />
        </label>
        <ul className="palette-list" role="listbox">
          {list.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === idx} className={`${i === idx ? "on" : ""} ${c.id === "ask" ? "ask" : ""}`} onMouseEnter={() => setIdx(i)} onClick={() => runAt(i)}>
              {c.id === "ask" ? <I.sparkle size={14} /> : <span className="pal-dot" />}
              <span className="pal-title">{c.title}{c.hint && <em>{c.hint}</em>}</span>
              {c.keys && <kbd>{c.keys}</kbd>}
            </li>
          ))}
          {!list.length && <li className="muted small pad">{t("editor.shell.palette.none")}</li>}
        </ul>
      </div>
    </div>
  );
}
