import { useEffect, useState } from "react";
import { openWorkbench } from "../../../web/App.tsx";

/**
 * 分镜台不再是单独的页面（分镜是编辑页的一种看法）。旧链接 ?wb=storyboard&s=<分镜 id>
 * 打开那个分镜所在项目的「分镜」看法；没带分镜的回首页。
 */
export default function StoryboardRedirect() {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const cur = new URLSearchParams(location.search);
    const id = cur.get("s");
    if (!id) { openWorkbench(null); return; }
    void (async () => {
      try {
        const r = await fetch(`/api/wb/storyboard/where/${encodeURIComponent(id)}`, { headers: { "x-aicut-client": "1" } });
        const data = (await r.json()) as { projectId?: string; error?: string };
        if (!r.ok || !data.projectId) throw new Error(data.error ?? "找不到这个分镜");
        const q = new URLSearchParams();
        for (const k of ["shell", "surface"]) { const v = cur.get(k); if (v) q.set(k, v); }
        q.set("project", data.projectId);
        q.set("view", "storyboard");
        history.replaceState(null, "", `?${q}`);
        dispatchEvent(new PopStateEvent("popstate"));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);
  return (
    <div className="center-msg">
      {error ? <><strong>打不开这个分镜</strong><span className="muted">{error}</span><button className="btn" onClick={() => openWorkbench(null)}>回首页</button></> : <i className="spin lg" />}
    </div>
  );
}
