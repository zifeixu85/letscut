/**
 * 单选组的方向键（审视清单第 29 条）：焦点在某组 `role="radiogroup"` 里的一个 `role="radio"` 上时，
 * ← ↑ 选上一个、→ ↓ 选下一个（到头绕回），Home / End 选第一个 / 最后一个；焦点跟着走，选中也跟着变（单选组的惯例）。
 * 全应用装一次（main.tsx），各页面的单选组不用自己写。Tab 照旧能走到每一项。
 *
 * 只接管键盘走到的单选（Tab、方向键或程序挪过来的焦点）。鼠标点出来的焦点不接管，按键照旧交给页面：
 * 编辑页里点了一下分段控件再按 ← → 还是逐帧走、Home / End 还是跳到开头 / 结尾（快捷键跟剪映走）。
 *
 * 跳过的：灰着的、看不见的（收起的「更多风格」里的）、套在里面另一组的。
 * 接管了才不再往下传，免得编辑页把同一个方向键当成挪播放头。

 * 「鼠标点出来的」自己记（按下指针后紧跟着的那次聚焦），不用 :focus-visible：Chrome 在按键那一刻会把当前焦点改成
 * :focus-visible，按键处理时它总是真的（11-13 真浏览器里看到的）。
 */

export type RadioKey = "ArrowLeft" | "ArrowUp" | "ArrowRight" | "ArrowDown" | "Home" | "End";

const KEYS: ReadonlySet<string> = new Set<RadioKey>(["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Home", "End"]);

/** where focus goes from `at` (an index into `count` radios) for `key`; null: the key does nothing here */
export function nextRadio(count: number, at: number, key: string): number | null {
  if (count < 2 || at < 0 || !KEYS.has(key)) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  return (at + step + count) % count;
}

const usable = (group: Element) => (el: HTMLElement): boolean =>
  el.closest('[role="radiogroup"]') === group && !(el as HTMLButtonElement).disabled && el.getAttribute("aria-disabled") !== "true" && el.getClientRects().length > 0;

function onKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !KEYS.has(e.key)) return;
  const radio = (e.target as Element | null)?.closest?.<HTMLElement>('[role="radio"]');
  const group = radio?.closest('[role="radiogroup"]');
  // a focus the mouse left behind is not the keyboard's: the page keeps its keys
  if (!radio || !group || radio === pointerFocus) return;
  const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')].filter(usable(group));
  const to = nextRadio(radios.length, radios.indexOf(radio), e.key);
  const next = to === null ? undefined : radios[to];
  if (!next) return;
  e.preventDefault();
  e.stopPropagation();
  next.focus();
  if (next.getAttribute("aria-checked") !== "true") next.click();
}

/** the element a pointer press focused (null once focus moves any other way) */
let pointerFocus: Element | null = null;
/** a pointer is down: the focus that follows is the mouse's */
let pointerDown = false;

const onPointerDown = (): void => { pointerDown = true; };
// Focus moves on the press. Clear the press on release or cancel so a later Tab can set its own focus origin.
const onPointerUp = (): void => { pointerDown = false; };
const onFocusIn = (e: FocusEvent): void => { pointerFocus = pointerDown ? (e.target as Element) : null; };

let installed = false;

/** once per page; capture phase, so it runs before the editor's own keys */
export function installRadioKeys(doc: Document = document): void {
  if (installed) return;
  installed = true;
  doc.addEventListener("pointerdown", onPointerDown, true);
  doc.addEventListener("pointerup", onPointerUp, true);
  doc.addEventListener("pointercancel", onPointerUp, true);
  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("keydown", onKey, true);
}
