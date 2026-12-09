// first: in the desktop window, changes carry the window secret (only the window may confirm spending)
import "./window-gate.ts";
// every request says the page's language, so errors come back in it
import "./request-lang.ts";
import { lazy, Suspense, useEffect, useState, type ComponentType, type LazyExoticComponent } from "react";
import { Editor } from "./Editor.tsx";
import { Home } from "./Home.tsx";
import { ExternalFollowToasts } from "./follow/ExternalFollowToasts.tsx";
import { api } from "./lib/api.ts";
import { applyTheme } from "./lib/theme.ts";
import { applyAccent, readAccentPref } from "./ui/accent.ts";
import { WORKBENCHES, workbenchById } from "../workbenches/registry.ts";
import { PAGE_LOADERS } from "./workbench-pages.ts";
import { keysApi } from "./keys/api.ts";
import { loadCostSource } from "./keys/cost.ts";
import { followSettingsLang } from "./lib/lang.ts";
import { Onboarding } from "./onboarding/Onboarding.tsx";

function currentProject(): string | null {
  return new URLSearchParams(location.search).get("project");
}

function currentWorkbench(): string | null {
  return new URLSearchParams(location.search).get("wb");
}

/**
 * Result-first workbenches, loaded on demand (?wb=<id>): the page of each one in the registry, from the generated list
 * of pages in this build (src/web/workbench-pages.ts). A workbench that is not in this build has no page, and
 * ?wb=<it> shows the home page.
 */
const WORKBENCH_PAGES: Record<string, LazyExoticComponent<ComponentType>> = Object.fromEntries(WORKBENCHES.flatMap((w) => {
  const load = PAGE_LOADERS[w.id];
  return load ? [[w.id, lazy(load)]] : [];
}));

const isWorkbench = (id: string) => Object.hasOwn(WORKBENCH_PAGES, id);

/** Open a workbench (null = home / editor launcher). */
/**
 * The query a new page starts from: only the app-wide flags (desktop shell, Codex host surface). Everything else
 * belongs to the page being left — a workbench's task id (?s=), step or batch — and must not reach the next one
 * (a clips task id opened in the remix workbench reads as an invalid remix task).
 */
function baseQuery(): URLSearchParams {
  const cur = new URLSearchParams(location.search);
  const q = new URLSearchParams();
  for (const k of ["shell", "surface"]) {
    const v = cur.get(k);
    if (v) q.set(k, v);
  }
  return q;
}

export function openWorkbench(id: string | null) {
  const q = baseQuery();
  if (id) q.set("wb", id);
  history.pushState(null, "", `?${q}`);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** Navigate inside the SPA while keeping the ?surface flag (Codex host mode). */
export function navigate(projectId: string | null) {
  const q = projectId ? baseQuery() : new URLSearchParams(location.search);
  if (projectId) q.set("project", projectId);
  else q.delete("project");
  history.pushState(null, "", `?${q}`);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function App() {
  const [projectId, setProjectId] = useState(currentProject);
  const [wb, setWb] = useState(currentWorkbench);
  // first run on a Mac without the platform: pick the AI partner, then (optionally) own keys (docs/keys.md)
  const [guide, setGuide] = useState(false);

  useEffect(() => {
    const onPop = () => { setProjectId(currentProject()); setWb(currentWorkbench()); };
    addEventListener("popstate", onPop);
    api.settings().then((s) => { followSettingsLang(s.language); applyTheme(s.theme); applyAccent(readAccentPref(s.accent), workbenchById("editor")?.color); }).catch(() => applyTheme("dark"));
    void loadCostSource();
    void keysApi.edition().then((e) => setGuide(e.guide)).catch(() => {});
    return () => removeEventListener("popstate", onPop);
  }, []);

  return (
    <>
      {projectId ? <Editor key={projectId} projectId={projectId} /> : wb && WORKBENCH_PAGES[wb] ? (
        <Suspense fallback={<div className="wb-loading"><i className="spin" /></div>}>{(() => { const Page = WORKBENCH_PAGES[wb]!; return <Page />; })()}</Suspense>
      ) : <Home />}
      {guide && <Onboarding onDone={() => setGuide(false)} />}
      <ExternalFollowToasts navigate={navigate} isWorkbench={isWorkbench} />
    </>
  );
}
