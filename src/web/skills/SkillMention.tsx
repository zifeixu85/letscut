import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { t } from "../../core/i18n/index.ts";
import { applyMention, findMention, matchMentions, type MentionItem } from "../../core/skills/mention.ts";
import { I } from "../components/icons.tsx";
import { SettingsDialog } from "../components/SettingsDialog.tsx";
import { loadMentionItems, refreshMentions } from "./mention-items.ts";
import "./skills.css";

/**
 * 「@」 in the chat box: typing @ opens a list of the enabled Skills and plugins; ↑↓ to choose, ↩ / Tab to insert
 * `@name`, Esc to close. Mounted by ChatPanel (S1) next to its textarea; it listens to the textarea itself and takes
 * the keys only while the list is open, so the chat's own Enter-to-send is untouched otherwise.
 */

interface Props {
  /** the project whose own assets (本片资产) are offered first */
  projectId?: string;
  input: RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (text: string) => void;
}

export function SkillMention({ projectId, input, text, setText }: Props) {
  const [at, setAt] = useState<{ start: number; query: string } | null>(null);
  const [items, setItems] = useState<MentionItem[] | null>(null);
  const [active, setActive] = useState(0);
  const [settings, setSettings] = useState(false);
  const [box, setBox] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const shown = at ? matchMentions(items ?? [], at.query) : [];
  const state = useRef({ at, shown, active });
  state.current = { at, shown, active };
  /** the @ closed with Esc: stays closed until the caret leaves it */
  const dismissed = useRef<number | null>(null);

  /** where the caret is now: open, update or close the list */
  const sync = useCallback(() => {
    const el = input.current;
    if (!el || document.activeElement !== el) { setAt(null); return; }
    const found = el.selectionStart === el.selectionEnd ? findMention(el.value, el.selectionStart) : null;
    if (found?.start !== dismissed.current) dismissed.current = null;
    const m = dismissed.current === null ? found : null;
    setAt((prev) => (prev?.start === m?.start && prev?.query === m?.query ? prev : m));
    if (m) {
      const r = el.getBoundingClientRect();
      setBox({ left: r.left, bottom: innerHeight - r.top + 8, width: Math.min(Math.max(r.width, 260), 380) });
    }
  }, [input]);

  useEffect(() => { sync(); }, [text, sync]);
  useEffect(() => { setActive(0); }, [at?.query, at?.start]);
  useEffect(() => {
    if (!at || items) return;
    loadMentionItems(projectId).then(setItems, () => setItems([]));
  }, [at, items, projectId]);
  // a reopened list shows Skills switched on since
  useEffect(() => { if (!at) setItems(null); }, [at]);

  const pick = useCallback((item: MentionItem) => {
    const el = input.current;
    const cur = state.current.at;
    if (!el || !cur) return;
    const next = applyMention(el.value, cur, item.token);
    setText(next.text);
    setAt(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(next.caret, next.caret); });
  }, [input, setText]);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    // on the textarea itself: runs before the chat's own onKeyDown, which stopPropagation keeps out while the list is open
    const onKey = (e: KeyboardEvent) => {
      const { at: cur, shown: list, active: idx } = state.current;
      if (!cur || e.isComposing) return;
      const take = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === "Escape") { take(); dismissed.current = cur.start; setAt(null); return; }
      if (!list.length) return;
      if (e.key === "ArrowDown") { take(); setActive((idx + 1) % list.length); }
      else if (e.key === "ArrowUp") { take(); setActive((idx - 1 + list.length) % list.length); }
      else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { take(); pick(list[idx]!); }
    };
    const onMove = () => requestAnimationFrame(sync);
    const onBlur = () => setTimeout(sync, 120);
    el.addEventListener("keydown", onKey);
    el.addEventListener("keyup", onMove);
    el.addEventListener("click", onMove);
    el.addEventListener("focus", onMove);
    el.addEventListener("blur", onBlur);
    return () => {
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("keyup", onMove);
      el.removeEventListener("click", onMove);
      el.removeEventListener("focus", onMove);
      el.removeEventListener("blur", onBlur);
    };
  }, [input, pick, sync]);

  return (
    <>
      {at && box && (
        <div className="sk-mention" style={{ left: box.left, bottom: box.bottom, width: box.width }} onMouseDown={(e) => e.preventDefault()}>
          <div className="sk-mention-head small muted">{at.query ? t("skills.mentionQuery", { q: at.query }) : t("skills.mentionHead")}</div>
          {!items ? <div className="sk-mention-empty small muted">{t("skills.mentionLoading")}</div> : shown.length ? (
            <div className="sk-mention-list" role="listbox" aria-label={t("skills.mentionAria")}>
              {shown.map((item, i) => (
                <button key={`${item.kind}:${item.token}`} role="option" aria-selected={i === active} className={`sk-mention-item ${i === active ? "on" : ""}`}
                  onMouseEnter={() => setActive(i)} onClick={() => pick(item)} title={t("skills.mentionItemTip", { token: item.token, hint: item.hint })}>
                  <span className={`sk-mention-kind ${item.kind}`}>{item.kind === "skill" ? t("skills.kindSkill") : item.kind === "asset" ? t("skills.kindAsset") : t("skills.kindPlugin")}</span>
                  <span className="sk-mention-text"><b data-user-content>{item.label}</b><small className="muted" data-user-content>{item.hint || t("skills.noDescription")}</small></span>
                </button>
              ))}
            </div>
          ) : (
            <div className="sk-mention-empty small muted">{items.length ? t("skills.mentionNoMatch") : t("skills.mentionNothing")}</div>
          )}
          <button className="sk-mention-manage" onClick={() => { setAt(null); setSettings(true); }} title={t("skills.manageTip")}>
            <I.settings size={13} />{t("skills.manage")}
          </button>
        </div>
      )}
      {settings && <SettingsDialog tab="skills" onClose={() => { setSettings(false); refreshMentions(); }} />}
    </>
  );
}
