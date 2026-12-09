import { useEffect, useState } from "react";
import type { Unreadable } from "../../server/store-files.ts";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { http } from "../ui/http.ts";
import { brokenName, brokenNote, recoverPath } from "./unreadable.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * Projects whose project.json cannot be read (src/server/store-files.ts), listed under the recent projects instead of
 * left out without a word. One row each: the name, what is wrong, and either a button that puts the
 * previous save back or one that shows the folder. Nothing at all when every project opens.
 */
export function UnreadableProjects({ onRestored }: { onRestored: () => void }) {
  const toast = useEditor((s) => s.toast);
  const [items, setItems] = useState<Unreadable[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => { http<Unreadable[]>("GET", "/api/projects/unreadable").then(setItems).catch(() => setItems([])); };
  useEffect(load, []);

  const restore = async (p: Unreadable) => {
    setBusy(p.id);
    try {
      await http("POST", recoverPath(p.id), {});
      toast({ tone: "ok", text: t("home.brokenRestored", { name: brokenName(p) }) });
      load();
      onRestored();
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const reveal = (p: Unreadable) => {
    http("POST", `/api/projects/${encodeURIComponent(p.id)}/reveal`, { target: "project" }).catch((e) => toast({ tone: "error", text: errText(e) }));
  };

  if (items.length === 0) return null;
  return (
    <ul className="home-broken" aria-label={t("home.brokenList")}>
      {items.map((p) => (
        <li key={p.id}>
          <span className="home-broken-icon" aria-hidden="true"><I.film size={16} /></span>
          <span className="home-broken-text"><b>{brokenName(p)}</b><small>{brokenNote(p)}</small></span>
          {p.canRestore ? (
            <button type="button" className="btn sm" disabled={busy !== null} onClick={() => void restore(p)} title={t("home.brokenRestoreTip")}>
              <I.restore size={13} />{busy === p.id ? t("home.brokenRestoring") : t("home.brokenRestore")}
            </button>
          ) : (
            <button type="button" className="btn sm ghost" onClick={() => reveal(p)} title={t("home.brokenRevealTip", { id: p.id, kept: p.keptAs })}>
              <I.folder size={13} />{t("home.reveal")}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
