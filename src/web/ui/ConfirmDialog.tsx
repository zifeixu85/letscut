import { useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useLayer } from "./layers.ts";
import { t as tr } from "../../core/i18n/index.ts";

/**
 * 确认框：替代浏览器原生的 confirm()（原生的在桌面窗口里样子不对，Esc 还会落到时间线上）。
 * 用应用自己的对话框样式（app.css 的 .modal-*），登记在弹层栈里：Esc、点遮罩都算「取消」，只关这一层。
 *
 *   if (!(await askConfirm({ title: "删除切片任务", body: "已经生成的切片项目会保留。", ok: "删除", danger: true }))) return;
 *
 * 文案照搬原来 confirm() 里的话，只是拆成标题和说明；按钮写清楚这一下做什么（「删除」「重新分析」），不写「确定」。
 */

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** the confirming button says what it does: 删除、重新分析、换 */
  ok: string;
  cancel?: string;
  /** deleting or throwing work away: the confirming button is red and does not take focus */
  danger?: boolean;
}

interface ConfirmDialogProps extends ConfirmOptions { onAnswer: (yes: boolean) => void }

export function ConfirmDialog({ title, body, ok, cancel = tr("common.cancel"), danger = false, onAnswer }: ConfirmDialogProps) {
  const box = useRef<HTMLDivElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  useLayer(true, () => onAnswer(false), box, { modal: true });
  // a risky answer is never one Enter away: focus 取消 then
  useEffect(() => { (danger ? safe : go).current?.focus(); }, [danger]);
  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onAnswer(false); }}>
      <div ref={box} className="modal" role="alertdialog" aria-modal="true" aria-labelledby="ui-confirm-title" style={{ width: 420 }}>
        <header className="modal-head"><h2 id="ui-confirm-title">{title}</h2></header>
        {body && <div className="modal-body">{typeof body === "string" ? <p>{body}</p> : body}</div>}
        <footer className="modal-foot">
          <button ref={safe} className="btn ghost" onClick={() => onAnswer(false)}>{cancel}</button>
          <button ref={go} className={`btn ${danger ? "danger" : "primary"}`} onClick={() => onAnswer(true)}>{ok}</button>
        </footer>
      </div>
    </div>
  );
}

/** Ask, wait for the answer (Esc and a click on the backdrop answer no). */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  const host = document.createElement("div");
  host.dataset.uiConfirm = "";
  document.body.append(host);
  const root = createRoot(host);
  const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  return new Promise((resolve) => {
    const answer = (yes: boolean) => {
      root.unmount();
      host.remove();
      back?.focus();
      resolve(yes);
    };
    root.render(<ConfirmDialog {...opts} onAnswer={answer} />);
  });
}
