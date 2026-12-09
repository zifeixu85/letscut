import { useCallback, useEffect, useRef, useState } from "react";
import type { Scene } from "../../core/scenes.ts";
import { navigate } from "../App.tsx";
import { api, type ModelList } from "../lib/api.ts";
import { defaultFlow, saveFlow, type ChatFlow } from "../lib/auto-flow.ts";
import { errText } from "../lib/format.ts";
import { useRuntimes } from "../lib/runtimes.ts";
import { useEditor } from "../lib/store.ts";
import { rememberView } from "../storyboard/view.ts";
import { canStart, kindOfName, planStart, type StartAspect, type StartFile, type StartSize } from "./plan.ts";
import { fmt, t } from "../../core/i18n/index.ts";

export type AgentId = "codex" | "claude";
export type StartBusy = null | "pick" | "locate" | "create";

/** A file in the composer: ready to go, still being found on this Mac, or kept in the browser for upload. */
export interface PendingStartFile extends StartFile {
  status: "ready" | "locating";
  /** the dropped file itself, uploaded with the first message when this Mac's path is unknown */
  blob?: File;
}

/** Files the browser can upload with a message; bigger media must be found on disk (same limit as the chat). */
const MAX_UPLOAD = 300 * 1024 * 1024;

let seq = 0;
const nextKey = (): string => `s${++seq}`;
const baseName = (path: string): string => path.split(/[\\/]/).pop() ?? path;
const today = (): string => new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
export const sceneAspect = (s: Scene): StartAspect => (s.aspect === "any" ? "16:9" : s.aspect);

function desktopPath(file: File): string | undefined {
  try { return window.aicutDesktop?.pathForFile?.(file) || undefined; } catch { return undefined; }
}

/** Everything the home composer holds, and what 「开始」 does with it. */
export function useStart() {
  const toast = useEditor((s) => s.toast);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<PendingStartFile[]>([]);
  const [flow, setFlow] = useState<ChatFlow>("guided");
  const [size, setSize] = useState<StartSize>("auto");
  const [scene, setScene] = useState<Scene | null>(null);
  /** 「先多看几种」: open on the canvas */
  const [explore, setExplore] = useState(false);
  const [busy, setBusy] = useState<StartBusy>(null);
  const [agent, setAgent] = useState<AgentId>("codex");
  const [model, setModel] = useState<Record<AgentId, string>>({ codex: "", claude: "" });
  const [models, setModels] = useState<ModelList | null>(null);
  // kept current like the chat's: a login made in a terminal afterwards shows without a reload (src/web/lib/runtimes.ts)
  const { runtimes } = useRuntimes(agent);
  const live = useRef(files);
  live.current = files;

  useEffect(() => {
    api.settings().then((s) => {
      setAgent(s.agent);
      setModel({ codex: s.codexModel ?? "", claude: s.claudeModel ?? "" });
      setFlow(defaultFlow(s));
    }).catch(() => { /* defaults stay */ });
    api.models().then(setModels).catch(() => setModels(null));
  }, []);

  /** Same as the chat's picker: the choice is the app-wide default for the AI partner. */
  const pickModel = useCallback((a: AgentId, m: string) => {
    setAgent(a);
    setModel((prev) => ({ ...prev, [a]: m }));
    api.saveSettings({ agent: a, ...(a === "codex" ? { codexModel: m || undefined } : { claudeModel: m || undefined }) })
      .catch((e: unknown) => toast({ tone: "error", text: t("start.modelNotSaved", { why: errText(e) }) }));
  }, [toast]);

  const addPaths = useCallback((paths: string[]) => {
    if (!paths.length) return;
    setFiles((list) => [...list, ...paths.map((p) => ({ key: nextKey(), name: baseName(p), kind: kindOfName(p), path: p, status: "ready" as const }))]);
  }, []);

  const pickFiles = useCallback(async () => {
    setBusy("pick");
    const picked = await api.pick("files", t("start.pickAttachments")).catch(() => ({ paths: [] as string[] }));
    setBusy(null);
    addPaths(picked.paths);
  }, [addPaths]);

  /** Dropped files become attachments; media is looked up on this Mac so it can be imported into the project. */
  const addDropped = useCallback(async (dropped: File[]) => {
    const entries: PendingStartFile[] = dropped.map((f) => {
      const path = desktopPath(f);
      const kind = kindOfName(f.name);
      return { key: nextKey(), name: f.name, kind, size: f.size, path, blob: path ? undefined : f, status: !path && kind !== "file" ? "locating" : "ready" };
    });
    setFiles((list) => [...list, ...entries]);
    const ask = entries.filter((e) => e.status === "locating");
    if (!ask.length) return;
    const found = await api.locateFiles(ask.map((e) => ({ name: e.name, size: e.blob!.size, modified: e.blob!.lastModified })))
      .then((r) => r.paths).catch(() => ask.map(() => null));
    const byKey = new Map(ask.map((e, i) => [e.key, found[i] ?? null]));
    const lost = ask.filter((e) => !byKey.get(e.key) && e.blob!.size > MAX_UPLOAD).map((e) => e.name);
    setFiles((list) => list
      .filter((it) => !lost.includes(it.name) || !byKey.has(it.key))
      .map((it) => {
        if (!byKey.has(it.key)) return it;
        const path = byKey.get(it.key) ?? undefined;
        return { ...it, path, blob: path ? undefined : it.blob, status: "ready" as const };
      }));
    if (lost.length) toast({ tone: "info", text: t("start.notFound", { names: fmt.list(lost) }) });
  }, [toast]);

  const removeFile = useCallback((key: string) => setFiles((list) => list.filter((f) => f.key !== key)), []);

  const ready = canStart({ text, files, scene: scene ? { name: scene.name, aspect: sceneAspect(scene) } : undefined }) && !files.some((f) => f.status === "locating");

  /** Create the project, hand the sentence and the documents to its chat, open the editor. */
  const begin = useCallback(async () => {
    if (busy || !ready) return;
    const current = live.current;
    const plan = planStart({ text, files: current, size, scene: scene ? { name: scene.name, aspect: sceneAspect(scene) } : undefined, today: today(), explore });
    setBusy("create");
    try {
      const p = await api.createProject(plan.title, plan.aspect, plan.media.length ? plan.media : undefined);
      if (plan.canvas) await api.setCanvas(p.id, plan.canvas).catch(() => { /* the AI or the user can still set it */ });
      if (scene) await api.setScene(p.id, scene.id, true).catch(() => { /* the project opens without the style */ });
      saveFlow(p.id, flow);
      if (plan.view) rememberView(p.id, plan.view);
      if (plan.message !== null) {
        const ids: string[] = [];
        for (const f of plan.chatFiles) {
          const blob = current.find((c) => c.key === f.key)?.blob;
          try {
            if (f.path) ids.push((await api.chatLink(p.id, f.path)).id);
            else if (blob && blob.size <= MAX_UPLOAD) ids.push((await api.chatUpload(p.id, blob)).id);
            else toast({ tone: "error", text: t("start.fileMissing", { name: f.name }) });
          } catch (e) {
            toast({ tone: "error", text: `${f.name}：${errText(e)}` });
          }
        }
        await api.send(p.id, plan.message, agent, model[agent] || undefined, undefined, ids, { flow, ...(flow === "auto" ? { source: "web" as const } : {}) })
          .catch((e: unknown) => toast({ tone: "error", text: t("start.notSent", { why: errText(e) }) }));
      }
      navigate(p.id);
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
      setBusy(null);
    }
  }, [busy, ready, text, size, scene, flow, agent, model, toast, explore]);

  return {
    text, setText, files, addPaths, addDropped, pickFiles, removeFile,
    flow, setFlow, size, setSize, scene, setScene, explore, setExplore,
    agent, model, models, runtimes, pickModel,
    busy, setBusy, ready, begin,
  };
}

export type StartState = ReturnType<typeof useStart>;
