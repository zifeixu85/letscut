import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./components.css";

/**
 * Hover tips for the whole page: any element with `title="名称：一句说明"` (or data-tip / data-tip-desc), and
 * icon buttons that only have an aria-label, get a clear tooltip — the name in bold and the description below —
 * shown quickly on hover and on keyboard focus. Mount once per page.
 */
interface Tip { name: string; desc?: string; x: number; y: number; below: boolean }

const SHOW_DELAY = 260;
const SWITCH_DELAY = 40;

function tipTarget(el: Element | null): HTMLElement | null {
  const hit = el?.closest<HTMLElement>("[title], [data-tip], button[aria-label], [role='tab'][aria-label], a[aria-label]");
  if (!hit || hit.closest("[data-no-tip]")) return null;
  // move a native title over so the browser's own slow tooltip does not show as well
  const title = hit.getAttribute("title");
  if (title) { hit.dataset.tip = title; hit.removeAttribute("title"); }
  return hit.dataset.tip || hit.getAttribute("aria-label") ? hit : null;
}

function readTip(el: HTMLElement): { name: string; desc?: string } | null {
  const raw = (el.dataset.tip || el.getAttribute("aria-label") || "").trim();
  if (!raw) return null;
  if (el.dataset.tipDesc) return { name: raw, desc: el.dataset.tipDesc };
  // "名称｜说明" (the clips workbench writes its tips this way)
  const bar = raw.indexOf("｜");
  if (bar > 0) return { name: raw.slice(0, bar).trim(), desc: raw.slice(bar + 1).trim() || undefined };
  // an ASCII colon between two digits is a ratio or a time (9:16, 00:12), not the end of a name
  const i = raw.search(/：|(?<!\d):|:(?!\d)/);
  // "名称：说明" / "Name: description" → bold name + description; short labels stay a single line.
  // A name is at most 18 characters in Chinese; a Latin name is longer in characters for the same words, so it may be 28.
  const limit = /[\u3400-\u9fff\uf900-\ufaff]/.test(raw.slice(0, Math.max(i, 0))) ? 18 : 28;
  if (i > 0 && i <= limit && raw.length - i > 2) return { name: raw.slice(0, i), desc: raw.slice(i + 1).trim() };
  // a label that just repeats the visible text adds nothing
  const visible = el.textContent?.replace(/\s+/g, "").trim() ?? "";
  if (!el.dataset.tip && visible && raw.replace(/\s+/g, "") === visible) return null;
  return { name: raw };
}

export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef<HTMLElement | null>(null);
  const shownAt = useRef(0);
  const visible = useRef(false);
  const bubble = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  visible.current = tip !== null;

  // keep the bubble inside the window
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!el || !tip) { setShift(0); return; }
    const r = el.getBoundingClientRect();
    const half = r.width / 2;
    setShift(Math.min(0, innerWidth - 10 - (tip.x + half)) + Math.max(0, 10 - (tip.x - half)));
  }, [tip]);

  useEffect(() => {
    const hide = () => {
      if (timer.current) clearTimeout(timer.current);
      current.current = null;
      setTip((t) => { if (t) shownAt.current = Date.now(); return null; });
    };
    const show = (el: HTMLElement) => {
      const content = readTip(el);
      if (!content) return;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      const below = r.top < 70;
      setTip({ ...content, x: Math.min(innerWidth - 12, Math.max(12, r.left + r.width / 2)), y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const schedule = (el: HTMLElement | null) => {
      if (el === current.current) return;
      if (timer.current) clearTimeout(timer.current);
      current.current = el;
      if (!el) { setTip(null); return; }
      // moving from one tip to the next shows it almost at once
      const warm = Date.now() - shownAt.current < 400 || visible.current;
      timer.current = setTimeout(() => { if (current.current === el && el.isConnected) { show(el); shownAt.current = Date.now(); } }, warm ? SWITCH_DELAY : SHOW_DELAY);
    };
    const over = (e: PointerEvent) => { if (e.pointerType !== "touch") schedule(tipTarget(e.target as Element)); };
    const focus = (e: FocusEvent) => { const el = e.target as HTMLElement; if (el.matches?.(":focus-visible")) schedule(tipTarget(el)); };
    // while a tip shows: its element can go away (a step changes, a list re-renders) or change its label while
    // hovered (保留 → 弃用); drop the tip with it, keep the text in step (merged from the remix workbench's own layer)
    const watch = setInterval(() => {
      const el = current.current;
      if (!el || !visible.current) return;
      if (!el.isConnected) { hide(); return; }
      const content = readTip(el);
      if (!content) { hide(); return; }
      setTip((t) => (t && (t.name !== content.name || t.desc !== content.desc) ? { ...t, ...content } : t));
    }, 300);
    addEventListener("pointerover", over, true);
    addEventListener("focusin", focus, true);
    addEventListener("pointerdown", hide, true);
    addEventListener("keydown", hide, true);
    addEventListener("scroll", hide, true);
    addEventListener("blur", hide);
    document.addEventListener("pointerleave", hide);
    return () => {
      removeEventListener("pointerover", over, true);
      removeEventListener("focusin", focus, true);
      removeEventListener("pointerdown", hide, true);
      removeEventListener("keydown", hide, true);
      removeEventListener("scroll", hide, true);
      removeEventListener("blur", hide);
      document.removeEventListener("pointerleave", hide);
      clearInterval(watch);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (!tip) return null;
  return (
    <div ref={bubble} className={`tip-bubble ${tip.below ? "below" : ""}`} role="tooltip" style={{ left: tip.x + shift, top: tip.y }}>
      <b>{tip.name}</b>
      {tip.desc && <span>{tip.desc}</span>}
    </div>
  );
}
