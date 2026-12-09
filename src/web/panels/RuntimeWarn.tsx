import { useEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";

interface Props {
  /** the AI chosen in the chat */
  name: string;
  /** why it cannot be used, and what to do (the server's words) */
  detail: string;
  /** ask again; the card goes away by itself once the AI can be used */
  onRecheck: () => Promise<unknown>;
}

/** Above the chat's input while the chosen AI cannot be used: why, and a button to check again now. */
export function RuntimeWarn({ name, detail, onRecheck }: Props) {
  const [checking, setChecking] = useState(false);
  const shown = useRef(true);
  useEffect(() => () => { shown.current = false; }, []);
  const recheck = () => {
    setChecking(true);
    void onRecheck().finally(() => { if (shown.current) setChecking(false); });
  };
  return (
    <div className="chat-warn" role="status">
      <strong>{t("editor.chat.warn.unavailable", { name })}</strong>
      <span>{detail}</span>
      {/* in a span: the card is a grid, a button straight in it would take the whole width */}
      <span>
        <button className="btn sm" disabled={checking} onClick={recheck}>
          {checking ? <><i className="spin" />{t("editor.chat.warn.rechecking")}</> : t("editor.chat.warn.recheck")}
        </button>
      </span>
    </div>
  );
}
