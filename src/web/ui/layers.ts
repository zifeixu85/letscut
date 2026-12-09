import { useEffect, useRef, type RefObject } from "react";

/**
 * 弹层栈：对话框、菜单、弹出层都登记在这里，统一处理 Esc 和点外面关闭（docs/design-system.md「弹层」）。
 *
 * - Esc 只关最上面一层，这个按键不再往下传（不会顺手清掉时间线的选区）。
 * - 模态的一层开着时，空格、S、Delete 这类键不会落到下面的时间线上：在弹层里打字照常，按键不冒泡到 window；
 *   焦点不在弹层里时，按键直接拦下。
 * - `outside: true` 的一层（菜单、弹出层）在它外面按下鼠标就关，点击照常落到被点的东西上。
 * - 模态的一层管焦点（11-13 交互第 32 条）：打开时焦点放进去（里面已经有焦点就不动），Tab / Shift+Tab 只在里面转，
 *   关掉以后焦点回到打开它的那个按钮。
 *
 * 没登记的旧弹层不受影响（栈空时什么都不做），所以可以一处一处迁。
 */

export interface LayerOptions {
  /** keys under it stay with it (dialogs); menus and popovers leave typing alone */
  modal?: boolean;
  /** close on a press outside its element (menus, popovers) */
  outside?: boolean;
}

interface Layer {
  id: number;
  close: () => void;
  /** the layer's own element(s): presses and keys inside any of them belong to it (a menu and the button that opens it) */
  el: () => Node | null | ReadonlyArray<Node | null>;
  modal: boolean;
  outside: boolean;
}

interface KeyLike { key: string; target: unknown; shiftKey?: boolean; preventDefault(): void; stopImmediatePropagation(): void; stopPropagation(): void }
interface PointerLike { target: unknown }

let stack: Layer[] = [];
let nextId = 1;

const top = (): Layer | undefined => stack[stack.length - 1];
const inside = (layer: Layer, target: unknown): boolean => {
  const got = layer.el();
  const els = Array.isArray(got) ? got : [got];
  return Boolean(target) && els.some((el) => el && typeof (el as { contains?: unknown }).contains === "function" && (el as Node).contains(target as Node));
};
const insideAny = (target: unknown): boolean => stack.some((l) => inside(l, target));

/** add a layer on top; returns the function that removes it */
export function pushLayer(close: () => void, el: Layer["el"], opts: LayerOptions = {}): () => void {
  const layer: Layer = { id: nextId++, close, el, modal: Boolean(opts.modal), outside: Boolean(opts.outside) };
  stack = [...stack, layer];
  return () => { stack = stack.filter((l) => l.id !== layer.id); };
}

export const layerCount = (): number => stack.length;
export const hasModalLayer = (): boolean => stack.some((l) => l.modal);

/**
 * Where Tab goes inside a modal layer: past the last item back to the first (Shift: the other way round), and from
 * anywhere outside the layer to its first (Shift: last) item. null leaves the move to the browser.
 */
export function tabTarget<T>(items: readonly T[], current: T | null, shift: boolean): T | null {
  if (!items.length) return null;
  const i = current === null ? -1 : items.indexOf(current);
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (i < 0) return shift ? last : first;
  if (!shift && i === items.length - 1) return first;
  if (shift && i === 0) return last;
  return null;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** the layer's first element (a dialog's box) */
function rootOf(layer: Layer): HTMLElement | null {
  const got = layer.el();
  const els = Array.isArray(got) ? got : [got];
  return (els.find((el) => el && typeof (el as Element).querySelectorAll === "function") as HTMLElement | undefined) ?? null;
}

/** the things Tab can reach inside an element, in order, leaving out hidden ones */
function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
}

/** Tab inside the top modal layer stays inside it */
function keepTabInside(layer: Layer, e: KeyLike): void {
  if (typeof document === "undefined") return;
  const root = rootOf(layer);
  if (!root) return;
  const items = focusables(root);
  const active = document.activeElement as HTMLElement | null;
  const next = tabTarget(items, active && root.contains(active) ? active : null, Boolean(e.shiftKey));
  if (!next && items.length) return;
  e.preventDefault();
  (next ?? root).focus();
}

/** window, capture phase: Esc closes the top layer; keys aimed at the page under a modal layer stop here */
export function onKeyCapture(e: KeyLike): void {
  const layer = top();
  if (!layer) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    layer.close();
    return;
  }
  if (e.key === "Tab" && layer.modal) {
    keepTabInside(layer, e);
    return;
  }
  if (hasModalLayer() && !insideAny(e.target)) e.stopImmediatePropagation();
}

/** document, bubble phase: typing inside a modal layer has reached its own handlers; the window shortcuts do not get it */
export function onKeyBubble(e: KeyLike): void {
  if (hasModalLayer() && insideAny(e.target)) e.stopPropagation();
}

/** window, capture phase: a press outside the top layer closes it when it asks for that */
export function onPointerCapture(e: PointerLike): void {
  const layer = top();
  if (layer?.outside && !inside(layer, e.target)) layer.close();
}

let installed = false;
function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("keydown", onKeyCapture as unknown as EventListener, true);
  document.addEventListener("keydown", onKeyBubble as unknown as EventListener);
  window.addEventListener("pointerdown", onPointerCapture as unknown as EventListener, true);
}
// before any page listener, so the stack sees every key first
install();

type Target = RefObject<HTMLElement | null>;

/**
 * Register an open layer: Esc / an outside press call onClose (the latest one), the top layer first.
 * `ref` is the layer's element; give several when the button that opens it sits outside (a press on that button
 * then toggles instead of closing and reopening).
 */
export function useLayer(open: boolean, onClose: () => void, ref: Target | readonly Target[], opts: LayerOptions = {}): void {
  const close = useRef(onClose);
  close.current = onClose;
  const refs = useRef(ref);
  refs.current = ref;
  const { modal = false, outside = false } = opts;
  useEffect(() => {
    if (!open) return;
    const els = () => { const r = refs.current; return Array.isArray(r) ? r.map((x: Target) => x.current) : (r as Target).current; };
    const pop = pushLayer(() => close.current(), els, { modal, outside });
    if (!modal || typeof document === "undefined") return pop;
    // a dialog takes the focus (unless something inside already has it, e.g. autoFocus) and gives it back when it closes
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const got = els();
    const root = (Array.isArray(got) ? got.find(Boolean) : got) ?? null;
    if (root && !root.contains(document.activeElement)) {
      if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
      root.focus({ preventScroll: true });
    }
    return () => {
      pop();
      const now = document.activeElement;
      if (opener?.isConnected && (!now || now === document.body || root?.contains(now))) opener.focus({ preventScroll: true });
    };
  }, [open, modal, outside]);
}

/** tests only */
export function resetLayers(): void {
  stack = [];
}
