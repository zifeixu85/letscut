import { useEditor } from "../lib/store.ts";
import { I } from "./icons.tsx";
import { t as tr } from "../../core/i18n/index.ts";

interface FollowToast {
  name: string;
  open(): void;
  close(): void;
}

export function Toasts({ follow }: { follow?: FollowToast | null }) {
  const toasts = useEditor((s) => s.toasts);
  const dismiss = useEditor((s) => s.dismiss);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {follow && (
        <div className="toast toast-info">
          <span data-user-content>{tr("editor.shell.externalFollow", { name: follow.name })}</span>
          <button className="toast-action" onClick={follow.open}>{tr("editor.chat.handoff.openHere")}</button>
          <button className="icon-btn ghost" aria-label={tr("common.close")} onClick={follow.close}><I.close size={13} /></button>
        </div>
      )}
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.tone === "ai" && <I.sparkle size={14} />}
          <span>{t.text}</span>
          {t.action && <button className="toast-action" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          <button className="icon-btn ghost" aria-label={tr("common.close")} onClick={() => dismiss(t.id)}><I.close size={13} /></button>
        </div>
      ))}
    </div>
  );
}
