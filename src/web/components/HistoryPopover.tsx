import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { useLayer } from "../ui/layers.ts";
import { api, type TxInfo } from "../lib/api.ts";
import { ago } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";

const who = (author: string): string => ({ user: t("editor.shell.history.you"), system: t("editor.shell.history.system"), codex: "Codex", claude: "Claude", host: "AI" } as Record<string, string>)[author] ?? author;

export function HistoryPopover({ onClose }: { onClose: () => void }) {
  const project = useEditor((s) => s.project)!;
  const [hist, setHist] = useState<{ undo: TxInfo[]; redo: TxInfo[] } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { api.history(project.id).then(setHist).catch(() => {}); }, [project.id, project.version]);
  // the anchor holds the button that opens it: a press there toggles instead of closing and reopening
  const anchor = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => { anchor.current = ref.current?.parentElement ?? null; }, []);
  // Esc / a press outside close it (src/web/ui/layers.ts); before, Esc did nothing here
  useLayer(true, onClose, anchor, { outside: true });

  return (
    <div className="menu history" ref={ref} role="dialog" aria-label={t("editor.shell.top.history")}>
      <div className="menu-title">{t("editor.shell.top.history")}</div>
      {!hist ? <div className="skeleton-row" /> : hist.undo.length === 0 ? <p className="muted small pad">{t("editor.shell.history.none")}</p> : (
        <ol>
          {hist.undo.slice(0, 30).map((tx, i) => (
            <li key={tx.id} className={tx.author !== "user" && tx.author !== "system" ? "ai" : ""}>
              <span className="who">{who(tx.author)}</span>
              <span className="what" data-user-content>{tx.label}<em>{tx.diff.summary}</em></span>
              <span className="when">{i === 0 ? t("editor.shell.history.latest") : ago(tx.at)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
