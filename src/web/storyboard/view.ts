import { useCallback, useEffect, useState } from "react";

/**
 * 编辑页的看法：时间线 / 分镜 / 画布。地址里的 view=storyboard 优先（首页说一句话进来、AI 给的链接），
 * 否则回到这个项目上次停的看法。换看法时改地址（不新增历史），刷新后还在原处。
 */

export type EditorView = "timeline" | "storyboard" | "canvas";
export const VIEWS: Array<{ id: EditorView; label: string; tip: string }> = [
  { id: "timeline", label: "时间线", tip: "时间线：逐帧精修" },
  { id: "storyboard", label: "分镜", tip: "分镜：一镜一张图一句话，一句话改整条片子" },
  { id: "canvas", label: "画布", tip: "画布：一直出东西，挑好的放进分镜和时间线" },
];

const key = (pid: string) => `aicut-view:${pid}`;
const isView = (v: string | null): v is EditorView => v === "timeline" || v === "storyboard" || v === "canvas";

function initial(pid: string): EditorView {
  const fromUrl = new URLSearchParams(location.search).get("view");
  if (isView(fromUrl)) return fromUrl;
  try {
    const kept = localStorage.getItem(key(pid));
    if (isView(kept)) return kept;
  } catch { /* storage blocked: the timeline */ }
  return "timeline";
}

export function useEditorView(pid: string): [EditorView, (v: EditorView) => void] {
  const [view, setView] = useState<EditorView>(() => initial(pid));
  // another project in the same editor: its own view
  useEffect(() => setView(initial(pid)), [pid]);
  const change = useCallback((v: EditorView) => {
    setView(v);
    try { localStorage.setItem(key(pid), v); } catch { /* ignore */ }
    const q = new URLSearchParams(location.search);
    if (v !== "timeline") q.set("view", v); else q.delete("view");
    history.replaceState(history.state, "", `?${q}`);
  }, [pid]);
  return [view, change];
}

/** 记下这个项目打开时停在哪个看法（首页只说了一个想法、没带素材时，建好项目进编辑页就落在「分镜」） */
export function rememberView(pid: string, view: EditorView): void {
  try { localStorage.setItem(key(pid), view); } catch { /* storage blocked: the URL still decides */ }
}
