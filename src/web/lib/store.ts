import { create } from "zustand";
import { t } from "../../core/i18n/index.ts";
import { projectDuration, type Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { jobPlaces, type JobPlaces } from "./auto-flow.ts";
import { api, type ChatMessage, type Job, type ProjectMeta, type QueuedMessage, type TxInfo } from "./api.ts";
import { READ_ONLY_STOP } from "./read-only.ts";
import { setPresence, subscribe } from "../ui/live.ts";

/** Label of the server's automatic emphasis edit; undo takes it back together with the edit that caused it. */
const AUTO_EMPHASIS_LABEL = "自动标出重点";

export type Surface = "app" | "host";
/** the tabs behind the ⋯ of the left panel (src/web/preview/LeftExtra.tsx): one shows at a time, until it is closed */
export type LeftExtra = "transitions" | "package" | "digital";
export type LeftTab = "transcript" | "media" | "audio" | "captions" | LeftExtra;

export interface Toast { id: number; tone: "info" | "ok" | "error" | "ai"; text: string; action?: { label: string; run: () => void } }

interface EditorState {
  surface: Surface;
  projectId: string | null;
  project: Project | null;
  playhead: number;
  playing: boolean;
  /** pixels per second on the timeline */
  zoom: number;
  selection: string[];
  /** clip ids touched by the latest change, with who made it, for a brief highlight */
  flash: { ids: Set<string>; ai: boolean; at: number } | null;
  lastTx: TxInfo | null;
  jobs: Record<string, Job>;
  chat: ChatMessage[];
  chatRunning: boolean;
  /** messages waiting for the running AI turn (server-side queue) */
  chatQueue: QueuedMessage[];
  leftTab: LeftTab;
  /** a caption to bring into view in the captions panel (clicked in the preview) */
  focusCaption: { id: string; at: number } | null;
  toasts: Toast[];
  transcriptSelection: { assetId: string; start: number; end: number; text: string } | null;
  /** scene style, canvas mode and caption emphasis of the open project (kept beside the project) */
  meta: ProjectMeta;
  /** exports shown in the export panel (started in this window), with when they started and how to retry */
  exportWatch: Array<{ id: string; at: number; retry?: () => Promise<void> }>;
  /** why the open project can only be looked at (written by a newer version, src/server/store-files.ts); null when it can be changed */
  readOnly: string | null;

  open: (id: string) => Promise<void>;
  close: () => void;
  edit: (ops: OpInput[], label: string) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  seek: (us: number) => void;
  setPlaying: (p: boolean) => void;
  setZoom: (z: number) => void;
  select: (ids: string[]) => void;
  setLeftTab: (t: LeftTab) => void;
  revealCaption: (id: string) => void;
  toast: (t: Omit<Toast, "id">) => void;
  dismiss: (id: number) => void;
  setTranscriptSelection: (s: EditorState["transcriptSelection"]) => void;
  watchExport: (id: string, retry?: () => Promise<void>) => void;
  unwatchExport: (id: string) => void;
}

/** stops listening to the open project (src/web/ui/live.ts: one connection for the page, the project is one topic) */
let unlisten: (() => void) | null = null;
let toastSeq = 1;
let uiTimer: ReturnType<typeof setTimeout> | null = null;

const surface: Surface = new URLSearchParams(location.search).get("surface") === "host" ? "host" : "app";

function pushUi() {
  if (uiTimer) clearTimeout(uiTimer);
  uiTimer = setTimeout(() => {
    const s = useEditor.getState();
    if (s.projectId) api.ui(s.projectId, { playhead: s.playhead, selection: s.selection, transcriptSelection: s.transcriptSelection ?? undefined }).catch(() => {});
  }, 250);
}

/** projects for which this window already said "also open in another window" */
const peerNoticeShown = new Set<string>();

function connect(id: string) {
  unlisten?.();
  let opened = false;
  const onMessage = (raw: unknown) => {
    const msg = raw as
      | { type: "project"; project: Project; tx?: TxInfo; reason: string }
      | { type: "job"; job: Job }
      | { type: "chat"; message: ChatMessage }
      | { type: "chat-state"; running: boolean }
      | { type: "peers"; projectId: string; count: number }
      | { type: "chat-queue"; queue: QueuedMessage[] };
    const st = useEditor.getState();
    if (msg.type === "project") {
      if (msg.project.id !== st.projectId) return;
      const ai = Boolean(msg.tx && msg.tx.author !== "user" && msg.tx.author !== "system");
      const ids = new Set([...(msg.tx?.diff.added ?? []), ...(msg.tx?.diff.changed ?? [])]);
      const dur = projectDuration(msg.project);
      useEditor.setState({
        project: msg.project,
        // a restore brings a read-only project back with its reason; other events keep what opening it said
        ...("readOnly" in msg && typeof msg.readOnly === "string" ? { readOnly: msg.readOnly } : {}),
        lastTx: msg.tx ?? st.lastTx,
        flash: ids.size ? { ids, ai, at: Date.now() } : st.flash,
        playhead: Math.min(st.playhead, dur),
        selection: st.selection.filter((sid) => msg.project.tracks.some((t) => t.clips.some((c) => c.id === sid))),
      });
      if (msg.tx && ai && msg.reason === "edit") st.toast({ tone: "ai", text: `AI：${msg.tx.label} · ${msg.tx.diff.summary}` });
    } else if (msg.type === "job") {
      if (msg.job.kind === "meta") {
        if (msg.job.status === "done" && msg.job.result) useEditor.setState({ meta: msg.job.result as ProjectMeta });
        return;
      }
      useEditor.setState({ jobs: { ...st.jobs, [msg.job.id]: msg.job } });
      // the export panel shows its own exports' errors
      if (msg.job.status === "error" && !msg.job.quiet && !st.exportWatch.some((w) => w.id === msg.job.id)) st.toast({ tone: "error", text: t("editor.shell.jobFailed", { label: msg.job.label, message: msg.job.message ?? "" }) });
    } else if (msg.type === "chat") {
      const idx = st.chat.findIndex((m) => m.id === msg.message.id);
      const chat = idx >= 0 ? st.chat.map((m, i) => (i === idx ? msg.message : m)) : [...st.chat, msg.message];
      useEditor.setState({ chat });
    } else if (msg.type === "peers") {
      if (msg.projectId === st.projectId && msg.count > 1 && !peerNoticeShown.has(msg.projectId)) {
        peerNoticeShown.add(msg.projectId);
        st.toast({ tone: "info", text: t("editor.shell.peerNotice") });
      }
    } else if (msg.type === "chat-queue") {
      useEditor.setState({ chatQueue: msg.queue });
    } else if (msg.type === "chat-state") {
      useEditor.setState({ chatRunning: msg.running });
    }
  };
  const onOpen = () => {
    // after a reconnect (sleep, server restart) catch up on anything we missed
    if (!opened) { opened = true; return; }
    const st = useEditor.getState();
    // a push may land while this read is on its way: an answer older than what we already have is not used
    if (st.projectId === id) api.project(id).then((p) => {
      const now = useEditor.getState();
      if (now.projectId === id && !(now.project && now.project.version > p.version)) useEditor.setState({ project: p });
    }).catch(() => {});
  };
  unlisten = subscribe(id, onMessage, onOpen);
  // this window has the project open: the server counts windows by this, not by connections
  setPresence(id);
}

/** a read-only project: say why once, instead of sending a change the server will refuse */
function stopReadOnly(st: Pick<EditorState, "readOnly" | "toast">): boolean {
  if (st.readOnly) st.toast({ tone: "info", text: READ_ONLY_STOP });
  return Boolean(st.readOnly);
}

export const useEditor = create<EditorState>((set, get) => ({
  surface,
  projectId: null,
  project: null,
  playhead: 0,
  playing: false,
  zoom: 80,
  selection: [],
  flash: null,
  lastTx: null,
  jobs: {},
  chat: [],
  chatRunning: false,
  chatQueue: [],
  leftTab: "transcript",
  focusCaption: null,
  toasts: [],
  transcriptSelection: null,
  meta: { emphasis: "auto" },
  exportWatch: [],
  readOnly: null,

  open: async (id) => {
    set({ projectId: id, project: null, chat: [], jobs: {}, selection: [], playhead: 0, playing: false, meta: { emphasis: "auto" }, exportWatch: [], readOnly: null });
    connect(id);
    const [project, chat, jobs, scene] = await Promise.all([api.project(id), api.chat(id).catch(() => ({ messages: [] as ChatMessage[], running: false, queue: [] as QueuedMessage[] })), api.jobs(id).catch(() => []), api.scene(id).catch(() => null)]);
    const now = get();
    if (now.projectId !== id) return; // navigated away meanwhile
    if (scene) set({ meta: { scene: scene.scene?.id, canvas: scene.canvas.mode, emphasis: scene.emphasis } });
    if (now.project && now.project.version > project.version) return; // a newer live update already arrived
    const hasWords = project.assets.some((a) => a.words?.length);
    set({ readOnly: project.readOnly ?? null, project, chat: chat.messages, chatRunning: chat.running, chatQueue: chat.queue ?? [], jobs: Object.fromEntries(jobs.filter((j) => j.kind !== "meta").map((j) => [j.id, j])), leftTab: hasWords || !project.assets.length ? "transcript" : "media" });
  },
  close: () => {
    unlisten?.();
    unlisten = null;
    setPresence(null);
    set({ projectId: null, project: null });
  },
  edit: async (ops, label) => {
    const id = get().projectId;
    if (!id) return false;
    if (stopReadOnly(get())) return false;
    try {
      await api.ops(id, ops, label);
      return true;
    } catch (e) {
      get().toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
      return false;
    }
  },
  undo: async () => {
    const id = get().projectId;
    if (!id || stopReadOnly(get())) return;
    try {
      // the automatic emphasis belongs to the edit that made the captions: undo both at once
      const top = (await api.history(id)).undo[0];
      await api.undo(id);
      if (top?.label === AUTO_EMPHASIS_LABEL) await api.undo(id).catch(() => {});
    } catch (e) { get().toast({ tone: "info", text: e instanceof Error ? e.message : t("editor.shell.cantUndo") }); }
  },
  redo: async () => {
    const id = get().projectId;
    if (!id || stopReadOnly(get())) return;
    try { await api.redo(id); } catch (e) { get().toast({ tone: "info", text: e instanceof Error ? e.message : t("editor.shell.cantRedo") }); }
  },
  seek: (us) => {
    const p = get().project;
    const max = p ? projectDuration(p) : 0;
    set({ playhead: Math.max(0, Math.min(Math.round(us), max)) });
    pushUi();
  },
  setPlaying: (playing) => {
    const p = get().project;
    if (playing && p && get().playhead >= projectDuration(p) - 30_000) set({ playhead: 0 });
    set({ playing });
  },
  setZoom: (zoom) => set({ zoom: Math.max(8, Math.min(600, zoom)) }),
  select: (selection) => { set({ selection }); pushUi(); },
  setLeftTab: (leftTab) => set({ leftTab }),
  revealCaption: (id) => {
    set({ leftTab: "captions", selection: [id], focusCaption: { id, at: Date.now() } });
    get().select([id]);
  },
  toast: (t) => {
    // the same words already showing: keep that one (a key pressed twice, two controls stopped for one reason)
    if (get().toasts.some((x) => x.text === t.text && x.tone === t.tone)) return;
    const id = toastSeq++;
    set({ toasts: [...get().toasts.slice(-3), { ...t, id }] });
    setTimeout(() => get().dismiss(id), t.action ? 7000 : 3800);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  setTranscriptSelection: (transcriptSelection) => { set({ transcriptSelection }); pushUi(); },
  watchExport: (id, retry) => {
    const rest = get().exportWatch.filter((w) => w.id !== id);
    set({ exportWatch: [...rest, { id, at: get().exportWatch.find((w) => w.id === id)?.at ?? Date.now(), retry }].slice(-3) });
  },
  unwatchExport: (id) => set({ exportWatch: get().exportWatch.filter((w) => w.id !== id) }),
}));

/** Where each running job shows right now. */
export function useJobPlaces(chatOpen: boolean): JobPlaces<Job> {
  const jobs = useEditor((s) => s.jobs);
  const watched = useEditor((s) => s.exportWatch);
  const turnRunning = useEditor((s) => s.chatRunning);
  return jobPlaces(jobs, { cards: watched.map((w) => w.id), chatOpen, turnRunning });
}
