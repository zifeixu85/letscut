import { useRef, type ReactNode } from "react";
import { useLayer } from "../ui/layers.ts";
import { I } from "./icons.tsx";
import { t } from "../../core/i18n/index.ts";

interface ModalProps { title: string; onClose: () => void; children: ReactNode; width?: number; footer?: ReactNode }

export function Modal({ title, onClose, children, width = 520, footer }: ModalProps) {
  // the overlay stack (src/web/ui/layers.ts): Esc closes the top layer only and stops there (the editor selection
  // stays), and keys under the dialog (space, S, Delete) no longer reach the timeline
  const box = useRef<HTMLDivElement>(null);
  useLayer(true, onClose, box, { modal: true });
  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ width }}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn ghost" aria-label={t("common.close")} title={t("common.closeEsc")} onClick={onClose}><I.close /></button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}
