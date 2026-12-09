import { create } from "zustand";
import { useEditor, type LeftExtra, type LeftTab } from "../lib/store.ts";

/**
 * Which tab behind the ⋯ is out (转场、包装、数字人 not all laid out, one click away). One at a time: it
 * stays in the row while the user works in the other tabs and comes back after a refresh, until they close it.
 */

const KEY = "aicut.leftExtra";
const EXTRAS: readonly LeftTab[] = ["transitions", "package", "digital"];
export const isLeftExtra = (t: LeftTab): t is LeftExtra => EXTRAS.includes(t);

function remembered(): LeftExtra | null {
  try {
    const v = localStorage.getItem(KEY) as LeftTab | null;
    return v && isLeftExtra(v) ? v : null;
  } catch { return null; }
}

function remember(v: LeftExtra | null): void {
  try {
    if (v) localStorage.setItem(KEY, v);
    else localStorage.removeItem(KEY);
  } catch { /* not remembered in a private window */ }
}

/** `plain`: the ordinary tab to go back to when the one out is closed */
export const useLeftExtra = create<{ extra: LeftExtra | null; plain: LeftTab }>(() => ({ extra: remembered(), plain: "transcript" }));

// however a tab is opened (the ⋯, ⌘K, the inspector's 换转场), it comes out
useEditor.subscribe((s, prev) => {
  if (s.leftTab === prev.leftTab) return;
  if (!isLeftExtra(s.leftTab)) { useLeftExtra.setState({ plain: s.leftTab }); return; }
  useLeftExtra.setState({ extra: s.leftTab });
  remember(s.leftTab);
});

/** × on the tab: it goes back behind the ⋯. */
export function closeLeftExtra(): void {
  const { extra, plain } = useLeftExtra.getState();
  useLeftExtra.setState({ extra: null });
  remember(null);
  const st = useEditor.getState();
  if (st.leftTab === extra) st.setLeftTab(plain);
}
