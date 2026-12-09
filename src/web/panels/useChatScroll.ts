import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** this close to the bottom counts as being at the bottom (px) */
const NEAR = 48;

/** 「有新内容」 while the AI writes below the reader, 「回答好了」 once the turn is over */
export type ScrollNotice = "new" | "done" | null;

/**
 * The chat follows new content only while the reader is at its bottom: scrolled up, it stays where
 * it is — no pulling back, no jumping — and says there is more below, then that the answer is finished. Following
 * is instant (a smooth scroll restarted on every streamed word made the list jump). Sending goes to the bottom.
 * `ref` goes on the list: the hook follows the element itself, whichever one is mounted.
 */
export function useChatScroll(chat: readonly unknown[], running: boolean, projectId: string) {
  const list = useRef<HTMLDivElement | null>(null);
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => { list.current = node; setEl(node); }, []);
  const atBottom = useRef(true);
  const [notice, setNotice] = useState<ScrollNotice>(null);
  const pin = useCallback(() => {
    const node = list.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, []);

  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
      if (atBottom.current) setNotice(null);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    // whatever grows the list (streamed text, a card unfolding) keeps a reader who is at the bottom there
    const grow = new MutationObserver(() => { if (atBottom.current) pin(); });
    grow.observe(el, { childList: true, subtree: true, characterData: true });
    // so does the list getting shorter (a card above the input, such as 「还不能用」, appearing under the last reply)
    const resize = new ResizeObserver(() => { if (atBottom.current) pin(); });
    resize.observe(el);
    return () => { el.removeEventListener("scroll", onScroll); grow.disconnect(); resize.disconnect(); };
  }, [el, pin]);

  // another project's conversation opens at its end
  useLayoutEffect(() => {
    atBottom.current = true;
    setNotice(null);
    pin();
  }, [projectId, el, pin]);

  useLayoutEffect(() => {
    if (atBottom.current) pin();
    // a new answer under an old 「回答好了」 is new content again
    else if (chat.length) setNotice((n) => (running ? "new" : n ?? "new"));
  }, [chat, running, pin]);

  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && !atBottom.current) setNotice("done");
    wasRunning.current = running;
  }, [running]);

  /** the reader asked to see the end */
  const toBottom = useCallback(() => {
    atBottom.current = true;
    setNotice(null);
    pin();
  }, [pin]);
  return { ref, notice, toBottom };
}
