import {
  Background,
  BackgroundVariant,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  type Edge,
  type NodeChange,
  type NodeMouseHandler,
  type Viewport as FlowViewport,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { State } from "../components/States.tsx";
import { CANVAS_TASKS, groupRef, groupTitle, isDraft, linksOf, pendingShown, readCanvas, type CanvasItem, type ProjectCanvas } from "../../core/canvas/model.ts";
import type { Asset } from "../../core/model.ts";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { api, mediaUrl } from "../lib/api.ts";
import { dragHasFiles, droppedPaths } from "../lib/drop.ts";
import { useEditor } from "../lib/store.ts";
import { editCanvas } from "./api.ts";
import { CardNode, type CardData, type CardNodeType } from "./CardNode.tsx";
import { CanvasTools, type Tool } from "./CanvasTools.tsx";
import { GEN_KINDS, GenBar, kindCost, type DraftPatch, type GenKind } from "./GenBar.tsx";
import { DraftBar } from "./DraftBar.tsx";
import { kindName, newDraftCard } from "./draft.ts";
import { PlusButton, PlusWires } from "./PlusLayer.tsx";
import { canvasGen, canvasUse } from "./genApi.ts";
import { changedSince, readAnchors, type ProjectAnchor } from "../../core/canvas/anchors.ts";
import { ANCHOR_DRAG, useAssetsOpen } from "./assetsApi.ts";
import { SaveAsset } from "./SaveAsset.tsx";
import { FrameGrab, ShotPicker } from "./UseDialogs.tsx";
import { NEW_KEY, newMenuItems } from "./NewMenu.tsx";
import { CardPreview } from "./Playback.tsx";
import { spentIn } from "../../server/canvas/ask.ts";
import { MoveBurst, TEXT_H, TEXT_W, captionOf, cardsForAssets, loadViewport, newId, saveViewport } from "./place.ts";
import "./canvas.css";
import { useJobs } from "../ui/useJobs.ts";
import { t } from "../../core/i18n/index.ts";
import { RegionTitles } from "./RegionTitles.tsx";
import { useAutoRegions } from "./useAutoRegions.ts";
import { useFirstAim } from "./useFirstAim.ts";
import { useCloseOnOutside } from "./useCloseOnOutside.ts";
import type { TaskView } from "../ui/tasks.ts";

const CANVAS_TASK_KINDS: readonly string[] = Object.values(CANVAS_TASKS);
import { cost, costWord } from "../keys/cost.ts";

/**
 * 编辑页的第三种看法「画布」（设计稿第 12 版）。第 2 步：骨架。
 * 平时只有素材；悬停或选中才出连线（往左是来源，往右是用它生成的）；选中才出工具条；⋯ 和右键是同一份菜单。
 * 手势照 Figma / Miro：拖空白处框选，Shift / ⌘ 加选，空格或抓手拖动画布，双指滑动，捏合或 ⌘ + 滚轮缩放。
 * 数据都在 project.canvas，写都走一次编辑；看到哪只记在本机。
 */

const nodeTypes = { card: CardNode };
const now = (): string => new Date().toISOString();
const isTyping = (el: EventTarget | null): boolean => el instanceof HTMLElement && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);

interface Props { projectId: string }

export function CanvasView({ projectId }: Props) {
  return (
    <ReactFlowProvider>
      <CanvasInner projectId={projectId} />
    </ReactFlowProvider>
  );
}

/** 等刚导入的素材进到项目里（项目经 ws 推过来），最多等 8 秒 */
function waitForAssets(ids: string[]): Promise<Asset[]> {
  const pick = (): Asset[] | null => {
    const assets = useEditor.getState().project?.assets ?? [];
    const found = ids.map((id) => assets.find((a) => a.id === id));
    return found.every(Boolean) ? (found as Asset[]) : null;
  };
  const ready = pick();
  if (ready) return Promise.resolve(ready);
  return new Promise((resolve) => {
    const stop = useEditor.subscribe(() => {
      const got = pick();
      if (got) { stop(); clearTimeout(timer); resolve(got); }
    });
    const timer = setTimeout(() => { stop(); resolve(pick() ?? []); }, 8000);
  });
}

function CanvasInner({ projectId }: Props) {
  const flow = useReactFlow<CardNodeType>();
  const rawCanvas = useEditor((s) => s.project?.canvas);
  const assets = useEditor((s) => s.project?.assets);
  const project = useEditor((s) => s.project);
  const anchors = useMemo<ProjectAnchor[]>(() => (project ? readAnchors(project) : []), [project?.anchors, project?.storyboard]); // eslint-disable-line react-hooks/exhaustive-deps
  const [saving, setSaving] = useState<string[] | null>(null);
  /** 换成第 N 镜 / 取这一帧当图 的小窗开着哪一张 */
  const [using, setUsing] = useState<{ what: "shot" | "frame"; id: string } | null>(null);
  /** 大图预览开着哪一张（选中按空格，或双击图片、视频、声音卡） */
  const [preview, setPreview] = useState<string | null>(null);
  /** 代码视频做到哪了（卡片 id → 一句话） */
  const toast = useEditor((s) => s.toast);
  const lastTx = useEditor((s) => s.lastTx);
  const canvas = useMemo<ProjectCanvas>(() => readCanvas(rawCanvas), [rawCanvas]);
  const assetMap = useMemo(() => new Map((assets ?? []).map((a) => [a.id, a])), [assets]);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  const [tool, setTool] = useState<Tool>("select");
  const [hovered, setHovered] = useState<string | null>(null);
  /** the pointer is on the plus: the card it belongs to stays "hovered" while moving from the card to the plus */
  const plusHold = useRef(false);
  const unhover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const [zoom, setZoom] = useState(1);
  /** 点了加号：选生成什么的小菜单 */
  const [plusAt, setPlusAt] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  /** 空白处新建的菜单：屏幕上开在哪，东西放在画布上哪 */
  const [newAt, setNewAt] = useState<{ x: number; y: number; at: { x: number; y: number } } | null>(null);
  /** 上传的文件放在哪（空白处菜单里的「上传…」给的位置；工具条上的上传放在中间） */
  const uploadAt = useRef<{ x: number; y: number } | null>(null);
  /** 鼠标最后在画布上的位置（按 N、⌘V 时东西放在这里） */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  /** 生成框开着哪一张占位卡（先放占位卡，生成框挂在它旁边） */
  const [openDraft, setOpenDraft] = useState<string | null>(null);
  /** 资产库开着：底部工具条让到它左边 */
  const libOpen = useAssetsOpen((st) => st.open);
  const burst = useRef(new MoveBurst());
  /** the text card just placed with T, still being written for the first time */
  const fresh = useRef<string | null>(null);
  const dragging = useRef(new Set<string>());
  /** cards just asked for: selected as soon as they arrive (so their lines show and the bar can go on from them) */
  const selectNext = useRef(new Set<string>());
  const wrap = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const write = useCallback(async (edit: Parameters<typeof editCanvas>[1], label: string, merge?: string): Promise<boolean> => {
    if (!merge) burst.current.reset();
    return editCanvas(projectId, edit, label, merge);
  }, [projectId]);

  const onTextDone = useCallback((id: string, text: string) => {
    setEditing(null);
    const item = canvasRef.current.items[id];
    if (!item) return;
    // a card written right after it was placed is one undo step with its placing (same merge key)
    const merge = fresh.current === id ? `canvas-text:${id}` : undefined;
    fresh.current = null;
    if (!text.trim()) { void write({ remove: [id] }, merge ? t("canvas.step.added", { n: 1 }) : t("canvas.step.removed", { n: 1 }), merge); return; }
    if (text !== item.text) void write({ change: [{ id, text }] }, merge ? t("canvas.step.added", { n: 1 }) : t("canvas.step.text"), merge);
  }, [write]);

  const onResized = useCallback((id: string, r: { x: number; y: number; w: number; h: number }) => {
    void write({ change: [{ id, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }] }, t("canvas.step.resized"), burst.current.next());
  }, [write]);

  /** 加号：选生成什么；ids 是这次的参考（选中的那一组，或悬停的那一张） */
  const onPlus = useCallback((ids: string[], at: { x: number; y: number }) => {
    setMenu(null);
    const sel = flow.getNodes().filter((n) => n.selected).map((n) => n.id);
    if (ids.length === 1 && !sel.includes(ids[0]!)) setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === ids[0] })));
    setPlusAt({ ...at, ids });
  }, [flow]);

  /** 先放一张占位卡（记进项目，可撤销），再打开挂在它旁边的生成框 */
  const createDraft = useCallback(async (kind: GenKind, refs: readonly string[], opts: { point?: { x: number; y: number }; prompt?: string } = {}) => {
    const card = newDraftCard(canvasRef.current, kind, refs.filter((id) => canvasRef.current.items[id]), now(), opts);
    if (await write({ put: [card] }, t("canvas.step.newDraft", { kind: kindName(kind) }))) setOpenDraft(card.id);
  }, [write]);
  /** 生成框里的东西存进占位卡：同一张卡的这些修改并成一步撤销 */
  const saveDraft = useCallback((id: string, patch: DraftPatch) => {
    const card = canvasRef.current.items[id];
    if (!card || !isDraft(card)) return Promise.resolve(false);
    return editCanvas(projectId, { change: [{ id, ...patch }] }, t("canvas.step.draft"), `canvas-draft:${id}`);
  }, [projectId]);

  const onStop = useCallback((group: string) => {
    void canvasGen.stop(projectId, group).catch((e: Error) => toast({ tone: "error", text: e.message }));
  }, [projectId, toast]);

  const onRemoveCard = useCallback((id: string) => { void write({ remove: [id] }, t("canvas.step.removed", { n: 1 })); }, [write]);
  const onRedo = useCallback((id: string) => {
    const c = canvasRef.current;
    const g = c.items[id]?.group ? c.groups[c.items[id]!.group!] : undefined;
    if (!g || g.kind === "audio") return;
    // again: a new placeholder with the same words and references, the bar opens next to it
    void createDraft(g.kind, g.from, { prompt: g.prompt });
  }, [createDraft]);

  // the canvas's generations are tasks of this project (pushed, no polling): one per group, ref group:<id>.
  // When one ends and its cards still spin (written back late, or not at all), the server's fallback writes them.
  const jobs = useJobs(projectId, {
    kinds: CANVAS_TASK_KINDS,
    onSettled: (t) => {
      const gid = t.ref?.startsWith("group:") ? t.ref.slice(6) : null;
      // a missed fallback is not lost: the card shows how the task ended, and the next opening asks again
      if (gid && Object.values(canvasRef.current.items).some((i) => i.pending === gid)) void canvasGen.recover(projectId).catch(() => undefined);
    },
  });
  const tasksByRef = jobs.byRef;
  const taskList = jobs.list;
  const taskOf = useCallback((groupId: string): TaskView | undefined => tasksByRef(groupRef(groupId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0], [taskList]); // eslint-disable-line react-hooks/exhaustive-deps

  const [nodes, setNodes] = useState<CardNodeType[]>([]);
  // the automatic regions (canvas.md 第七节 C 步): titles, closed and one-row regions, piles of old versions
  const { view, stackOfFace, toggleStack, titles, acts: regionActs } = useAutoRegions(canvas, canvasRef, write, setNodes, project?.storyboard);

  const buildNode = useCallback((saved: CanvasItem, selected: boolean, prev?: CardNodeType): CardNodeType => {
    // a spinning card follows its group's task (pushed): what it is doing now, or how it ended before the card says so
    const task = saved.pending ? taskOf(saved.pending) : undefined;
    const shown = saved.pending ? pendingShown(task) : null;
    // two code videos in one group are made one after the other: the second says it is waiting its turn
    const waiting = task?.parts?.find((p) => p.id === saved.id)?.status === "queued";
    const item: CanvasItem = shown && !shown.spinning ? { ...saved, pending: undefined, error: shown.error } : saved;
    const a = item.media ? assetMap.get(item.media) : undefined;
    const group = item.group ? canvas.groups[item.group] : undefined;
    const firstOfGroup = group && !Object.values(canvas.items).some((o) => o.group === item.group && (o.y < item.y || (o.y === item.y && o.x < item.x)));
    const changed = group ? changedSince(anchors, group.anchors).map((id) => anchors.find((a) => a.id === id)?.name ?? t("canvas.deletedAsset")) : [];
    const data: CardData = {
      item,
      pid: projectId,
      asset: a ? { name: a.name, duration: a.duration, ...(a.width && a.height ? { width: a.width, height: a.height } : {}), ...(a.kind === "video" && (a.role === "graphic" || a.altPath) ? { seeThrough: true } : {}) } : null,
      onPreview: setPreview,
      caption: captionOf(item, a?.name),
      groupTitle: firstOfGroup && group ? groupTitle(canvas, group, (i) => (i.kind === "text" ? `「${(i.text ?? "").trim().slice(0, 10)}${(i.text ?? "").trim().length > 10 ? "…" : ""}」` : captionOf(i, i.media ? assetMap.get(i.media)?.name : undefined).name)) : undefined,
      editing: editing === item.id,
      onTextDone,
      onResized,
      onOpenDraft: setOpenDraft,
      onStop,
      stoppable: !group || (group.kind !== "image" && group.kind !== "video"),
      changed: item.pending || item.error ? [] : changed,
      step: shown?.spinning ? (waiting ? t("canvas.queued") : shown.step) : undefined,
      onRedo,
      onRemove: onRemoveCard,
      ...(stackOfFace.has(item.id) ? { stack: { key: stackOfFace.get(item.id)!.key, count: stackOfFace.get(item.id)!.members.length, old: stackOfFace.get(item.id)!.old, open: stackOfFace.get(item.id)!.open }, onStack: toggleStack } : {}),
    };
    const keepPos = prev && dragging.current.has(item.id);
    return {
      id: item.id,
      type: "card",
      position: keepPos ? prev.position : { x: item.x, y: item.y },
      width: keepPos ? prev.width : item.w,
      height: keepPos ? prev.height : item.h,
      selected,
      data,
      dragHandle: undefined,
    };
  }, [anchors, assetMap, canvas, editing, onRedo, onRemoveCard, onResized, onStop, onTextDone, projectId, taskOf, stackOfFace, toggleStack]);


  useCloseOnOutside(openDraft, () => setOpenDraft(null));

  // undoing a canvas step that spent credits: say once, quietly, that they are not refunded and ⇧⌘Z brings it back
  const [spentNote, setSpentNote] = useState<string | null>(null);
  const noted = useRef(new Set<string>());
  useEffect(() => {
    // an undo, then a redo, gives the step a new id: the same step is known by its name and when it was made
    const key = `${lastTx?.label}@${lastTx?.at}`;
    if (!lastTx?.undone || noted.current.has(key)) return;
    const credits = spentIn(lastTx.label);
    if (credits === null) return;
    noted.current.add(key);
    setSpentNote(t("canvas.spentUndone", { cost: cost(credits), unit: costWord() }));
  }, [lastTx]);
  // gone by itself after a few seconds (its own timer: the next undo or redo must not keep it up)
  useEffect(() => {
    if (!spentNote) return;
    const t = setTimeout(() => setSpentNote(null), 6000);
    return () => clearTimeout(t);
  }, [spentNote]);

  // the project's own pictures, videos and sounds, laid out by region: once per project (an old one is filled in, no undo step);
  // after that the server places what comes in, in the same step as the edit that brought it
  const [autoReady, setAutoReady] = useState(false);
  useEffect(() => {
    setAutoReady(false);
    void canvasGen.auto(projectId).catch((e: Error) => toast({ tone: "error", text: t("canvas.autoFailed", { reason: e.message }) })).finally(() => setAutoReady(true));
  }, [projectId, toast]);

  // cards left 「生成中」 by a server restart: the server fills paid ones from the platform and marks the rest 「上次没做完，可以重试」
  const hasPending = useMemo(() => Object.values(canvas.items).some((i) => i.pending), [canvas]);
  useEffect(() => {
    if (hasPending) void canvasGen.recover(projectId).catch(() => undefined);
  }, [projectId, hasPending]);

  // the project changed (this canvas, an undo, the AI): rebuild, keeping what is selected and what is being dragged
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      // an automatic card is a view of a project asset: one whose asset is not in the project (an undo back to before it came in) is not drawn
      return Object.values(canvas.items)
        .filter((item) => (!assets || !item.auto || !item.media || assetMap.has(item.media)) && !view.hidden.has(item.id))
        .sort((a, b) => a.at.localeCompare(b.at)).map((item) => {
          const wanted = selectNext.current.delete(item.id);
          // a card of an opened pile is drawn fanned out beside its face (not saved; closing the pile puts it back)
          const fan = view.fanned.get(item.id);
          return buildNode(fan ? { ...item, ...fan } : item, wanted || (old.get(item.id)?.selected ?? false), old.get(item.id));
        });
    });
  }, [canvas, buildNode, assets, assetMap, view]);


  const onNodesChange = useCallback((changes: NodeChange<CardNodeType>[]) => {
    setNodes((ns) => applyNodeChanges(changes, ns));
    // arrow keys move a focused card (React Flow's keyboard moves): saved like a drag; a mouse drag is saved on drag stop
    const keyed = changes.filter((c): c is Extract<NodeChange<CardNodeType>, { type: "position" }> => c.type === "position" && c.dragging === false && !!c.position && !dragging.current.has(c.id));
    const change = keyed.map((c) => ({ id: c.id, x: Math.round(c.position!.x), y: Math.round(c.position!.y) }))
      .filter((c) => { const it = canvasRef.current.items[c.id]; return it && (it.x !== c.x || it.y !== c.y); });
    if (change.length) void editCanvas(projectId, { change }, t("canvas.step.moved", { n: change.length }), burst.current.next());
  }, [projectId]);

  const selectedIds = useMemo(() => nodes.filter((n) => n.selected).map((n) => n.id), [nodes]);

  // the lines: only for the card under the pointer, or the one selected card
  const edges = useMemo<Edge[]>(() => {
    // a placeholder with its bar open shows where it comes from (all its references, like TapNow); else the card under the pointer
    const focus = openDraft ?? hovered ?? (selectedIds.length === 1 ? selectedIds[0] : null);
    if (!focus) return [];
    // only to cards that are drawn (not in a closed region, a hidden row or a closed pile)
    const { from: f0, to: t0 } = linksOf(canvas, focus);
    const from = f0.filter((id) => !view.hidden.has(id));
    const to = t0.filter((id) => !view.hidden.has(id));
    const line = (s: string, t: string): Edge => ({ id: `${s}->${t}`, source: s, target: t, type: "default", selectable: false, focusable: false, className: "cnv-link" });
    return [...from.map((f) => line(f, focus)), ...to.map((t) => line(focus, t))];
  }, [canvas, hovered, openDraft, selectedIds, view]);

  const onNodeDragStart = useCallback((_: unknown, __: unknown, dragged: CardNodeType[]) => {
    for (const n of dragged) dragging.current.add(n.id);
  }, []);
  const onNodeDragStop = useCallback((_: unknown, __: unknown, dragged: CardNodeType[]) => {
    const change = dragged
      .map((n) => ({ id: n.id, x: Math.round(n.position.x), y: Math.round(n.position.y) }))
      .filter((c) => { const it = canvasRef.current.items[c.id]; return it && (it.x !== c.x || it.y !== c.y); });
    const done = () => { for (const n of dragged) dragging.current.delete(n.id); };
    if (!change.length) { done(); return; }
    void write({ change }, t("canvas.step.moved", { n: change.length }), burst.current.next()).finally(done);
  }, [write]);

  const remove = useCallback((ids: string[]) => {
    if (!ids.length) return;
    void write({ remove: ids }, t("canvas.step.removed", { n: ids.length }));
  }, [write]);

  const duplicate = useCallback((ids: string[]) => {
    let c = canvasRef.current;
    const put: CanvasItem[] = [];
    for (const id of ids) {
      const item = c.items[id];
      if (!item) continue;
      const copy: CanvasItem = { ...item, id: newId(c), x: item.x + 32, y: item.y + 32, group: undefined, pending: undefined, by: "user", at: now() };
      put.push(copy);
      c = { ...c, items: { ...c.items, [copy.id]: copy } };
    }
    if (put.length) void write({ put }, t("canvas.step.copied", { n: put.length }));
  }, [write]);

  const download = useCallback((id: string) => {
    const item = canvasRef.current.items[id];
    if (!item?.media) return;
    const a = document.createElement("a");
    a.href = mediaUrl(projectId, item.media);
    a.download = assetMap.get(item.media)?.name ?? "";
    a.click();
  }, [assetMap, projectId]);

  /** 有做好的画面或声音的卡（放到时间线用得上的） */
  const usable = useCallback((ids: readonly string[]) => ids.filter((id) => { const i = canvasRef.current.items[id]; return !!i?.media && !i.pending && i.kind !== "text"; }), []);
  const toTimeline = useCallback((ids: string[]) => {
    const cards = usable(ids);
    if (!cards.length) return;
    void canvasUse.timeline(projectId, cards).then(
      (r) => toast({ tone: "ok", text: t("canvas.toTimelineDone", { n: r.placed }) }),
      (e: Error) => toast({ tone: "error", text: e.message }),
    );
  }, [projectId, toast, usable]);

  const menuItems = useCallback((ids: string[]): MenuEntry[] => {
    const one = ids.length === 1 ? canvasRef.current.items[ids[0]!] : undefined;
    const picture = one?.media && !one.pending && (one.kind === "image" || one.kind === "video" || one.kind === "code") ? one : undefined;
    const video = picture && assetMap.get(picture.media!)?.kind === "video" ? picture : undefined;
    return [
      ...(one?.kind === "text" && !one.pending ? [{ label: t("canvas.editText"), onSelect: () => setEditing(one.id), hint: t("canvas.doubleClick") }] : []),
      ...(usable(ids).length ? [{ label: ids.length > 1 ? t("canvas.toTimelineN", { n: usable(ids).length }) : t("canvas.toTimeline"), onSelect: () => toTimeline(ids) }] : []),
      ...(picture ? [{ label: video ? t("canvas.intoShotVideo") : t("canvas.intoShotPicture"), onSelect: () => setUsing({ what: "shot", id: picture.id }) }] : []),
      ...(video ? [{ label: t("canvas.grabFrame"), onSelect: () => setUsing({ what: "frame", id: video.id }) }] : []),
      ...(one?.media ? [{ label: t("canvas.downloadOriginal"), onSelect: () => download(one.id) }] : []),
      ...(ids.some((id) => canvasRef.current.items[id]?.kind === "image" && canvasRef.current.items[id]?.media) ? [{ label: t("canvas.saveAsAsset"), onSelect: () => setSaving(ids.filter((id) => canvasRef.current.items[id]?.kind === "image")) }] : []),
      ...(ids.some((id) => canvasRef.current.items[id]?.auto && canvasRef.current.items[id]?.held) ? [{ label: t("canvas.putBack"), onSelect: () => {
        const back = ids.filter((id) => canvasRef.current.items[id]?.auto && canvasRef.current.items[id]?.held);
        void write({ change: back.map((id) => ({ id, held: null })) }, t("canvas.step.putBack", { n: back.length }));
      } }] : []),
      { label: t("canvas.duplicate"), onSelect: () => duplicate(ids), hint: "⌘D" },
      "divider" as const,
      { label: ids.length > 1 ? t("canvas.deleteN", { n: ids.length }) : t("canvas.delete"), onSelect: () => remove(ids), danger: true, hint: "Delete" },
    ];
  }, [assetMap, download, duplicate, remove, toTimeline, usable, write]);

  const placeAssets = useCallback(async (paths: string[], at: { x: number; y: number }) => {
    try {
      const res = await api.importMedia(projectId, paths, false);
      const ids = res.assets.length ? res.assets : [];
      if (!ids.length) { toast({ tone: "info", text: t("canvas.alreadyIn") }); return; }
      const got = await waitForAssets(ids);
      const put = cardsForAssets(canvasRef.current, got, at, now());
      if (put.length) await write({ put }, t("canvas.step.added", { n: put.length }));
    } catch (e) {
      toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    }
  }, [projectId, toast, write]);

  const takeFiles = useCallback(async (files: FileList | File[], at: { x: number; y: number }) => {
    const r = await droppedPaths(files);
    if (!r.paths.length) {
      toast({ tone: "info", text: r.skipped.length && !r.missing.length ? t("canvas.onlyMedia") : t("canvas.notOnThisMac") });
      return;
    }
    await placeAssets(r.paths, at);
  }, [placeAssets, toast]);

  const centre = useCallback(() => {
    const box = wrap.current?.getBoundingClientRect();
    return flow.screenToFlowPosition({ x: (box?.left ?? 0) + (box?.width ?? 800) / 2, y: (box?.top ?? 0) + (box?.height ?? 600) / 2 });
  }, [flow]);

  const addText = useCallback(async (at: { x: number; y: number }) => {
    const id = newId(canvasRef.current);
    const ok = await write({ put: [{ id, kind: "text", x: Math.round(at.x), y: Math.round(at.y), w: TEXT_W, h: TEXT_H, text: "", from: [], by: "user", at: now() }] }, t("canvas.step.added", { n: 1 }), `canvas-text:${id}`);
    if (ok) { fresh.current = id; setEditing(id); }
  }, [write]);

  /** 剪贴板里的东西放到 at：图片、视频、声音像拖进来的一样；只有字就是一张文本卡 */
  const pasteData = useCallback(async (files: Blob[], text: string, at: { x: number; y: number }) => {
    const media = files.filter((f) => /^(image|video|audio)\//.test(f.type));
    if (media.length) {
      try {
        const paths = await Promise.all(media.map((f) => canvasUse.paste(projectId, f)));
        await placeAssets(paths, at);
      } catch (e) {
        toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    const words = text.trim();
    if (!words) { toast({ tone: "info", text: t("canvas.clipboardEmpty") }); return; }
    const id = newId(canvasRef.current);
    await write({ put: [{ id, kind: "text", x: Math.round(at.x), y: Math.round(at.y), w: TEXT_W, h: TEXT_H, text: words.slice(0, 4000), from: [], by: "user", at: now() }] }, t("canvas.step.pasted"));
  }, [placeAssets, projectId, toast, write]);

  /** 菜单里的「粘贴」：读系统剪贴板（读不了时提示按 ⌘V） */
  const pasteFromMenu = useCallback(async (at: { x: number; y: number }) => {
    try {
      const items = await navigator.clipboard.read();
      const blobs: Blob[] = [];
      let text = "";
      for (const it of items) {
        const media = it.types.find((t) => /^(image|video|audio)\//.test(t));
        if (media) blobs.push(await it.getType(media));
        else if (it.types.includes("text/plain")) text += await (await it.getType("text/plain")).text();
      }
      await pasteData(blobs, text, at);
    } catch {
      toast({ tone: "info", text: t("canvas.clipboardBlocked") });
    }
  }, [pasteData, toast]);

  /** 空白处新建的菜单开在屏幕上的 (x, y)，东西放在画布的同一个点 */
  const openNew = useCallback((x: number, y: number) => {
    setMenu(null);
    setPlusAt(null);
    setNewAt({ x, y, at: flow.screenToFlowPosition({ x, y }) });
  }, [flow]);

  /** 按 N、⌘V：鼠标在画布上就放在鼠标那里，不然放在中间 */
  const pointAt = useCallback((): { screen: { x: number; y: number }; at: { x: number; y: number } } => {
    const box = wrap.current?.getBoundingClientRect();
    const p = pointer.current;
    const screen = p && box && p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom ? p : { x: (box?.left ?? 0) + (box?.width ?? 800) / 2, y: (box?.top ?? 0) + (box?.height ?? 600) / 2 };
    return { screen, at: flow.screenToFlowPosition(screen) };
  }, [flow]);

  const fitAll = useCallback(() => { void flow.fitView({ padding: 0.15, duration: 200, maxZoom: 1 }); }, [flow]);
  const fitSelected = useCallback(() => {
    const ids = selectedIds.length ? selectedIds : [];
    if (ids.length) void flow.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.4, duration: 200, maxZoom: 1.5 });
  }, [flow, selectedIds]);

  // keys of this view (the editor stops its timeline keys while the canvas is shown)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.defaultPrevented) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="menu"], [role="dialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const sel = flow.getNodes().filter((n) => n.selected).map((n) => n.id);
      if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); duplicate(sel); return; }
      if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); setNodes((ns) => ns.map((n) => ({ ...n, selected: true }))); return; }
      if (mod || e.altKey) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(sel); return; }
      if (e.key === "Tab" && sel.length && !openDraft) { e.preventDefault(); void createDraft("image", sel.filter((id) => { const it = canvasRef.current.items[id]; return it && !isDraft(it) && !it.pending; })); return; }
      if (e.key === "Escape") { setPlusAt(null); setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n))); setMenu(null); return; }
      if (e.shiftKey && (e.code === "Digit1")) { e.preventDefault(); fitAll(); return; }
      if (e.shiftKey && (e.code === "Digit2")) { e.preventDefault(); fitSelected(); return; }
      if (e.shiftKey) return;
      const k = e.key.toLowerCase();
      if (k === NEW_KEY) { e.preventDefault(); const p = pointAt(); openNew(p.screen.x, p.screen.y); return; }
      if (k === "v") setTool("select");
      else if (k === "h") setTool("hand");
      else if (k === "t") setTool("text");
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [createDraft, duplicate, fitAll, fitSelected, flow, openDraft, openNew, pointAt, remove]);

  // ⌘V on the canvas: what is on the clipboard goes where the mouse is
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target) || !e.clipboardData) return;
      if ((e.target as HTMLElement | null)?.closest?.('[role="menu"], [role="dialog"], .cnv-gen, .cnv-lib')) return;
      if (!wrap.current?.isConnected) return;
      e.preventDefault();
      void pasteData(Array.from(e.clipboardData.files), e.clipboardData.getData("text/plain"), pointAt().at);
    };
    addEventListener("paste", onPaste);
    return () => removeEventListener("paste", onPaste);
  }, [pasteData, pointAt]);

  const initial = useMemo(() => loadViewport(projectId), [projectId]);
  useFirstAim(projectId, !initial && autoReady, nodes, view.regions);
  const onMoveEnd = useCallback((_: unknown, v: FlowViewport) => { setZoom(v.zoom); saveViewport(projectId, v); }, [projectId]);

  const onPaneClick = useCallback((e: React.MouseEvent) => {
    setMenu(null);
    setPlusAt(null);
    setNewAt(null);
    if (tool !== "text") return;
    setTool("select");
    void addText(flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }, [addText, flow, tool]);

  /** 能看大的：有素材、做好了的图片、视频、代码视频、声音 */
  const previewable = useCallback((item: CanvasItem | undefined): item is CanvasItem =>
    !!item && item.kind !== "text" && !!item.media && !item.pending && !item.error && assetMap.has(item.media), [assetMap]);
  /** 预览里左右键看的那一串：同一区域（自动摆的按区域，别的卡算一区），从上到下、从左到右 */
  const previewList = useCallback((id: string): CanvasItem[] => {
    const c = canvasRef.current;
    const region = c.items[id]?.auto?.region ?? "";
    return Object.values(c.items).filter((i) => previewable(i) && !i.stack && (i.auto?.region ?? "") === region).sort((a, b) => a.y - b.y || a.x - b.x);
  }, [previewable]);

  const onNodeDoubleClick: NodeMouseHandler<CardNodeType> = useCallback((_, node) => {
    const item = node.data.item;
    if (item.kind === "text" && !item.pending) setEditing(node.id);
    else if (previewable(item)) setPreview(node.id);
  }, [previewable]);

  // Space: a quick tap with a card selected opens the big preview (another tap or Esc closes it);
  // holding Space and dragging still pans the canvas (React Flow's pan key), so the two do not fight.
  // While the preview is open, ← → show the previous / next card of the same region.
  useEffect(() => {
    let down = 0;
    let moved = false;
    const onDown = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (preview) {
        if (e.code === "Space") { e.preventDefault(); e.stopPropagation(); setPreview(null); return; }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          // the canvas would also nudge the selected card with the arrows: the preview has them
          e.preventDefault();
          e.stopPropagation();
          const list = previewList(preview);
          const k = list.findIndex((i) => i.id === preview);
          const next = list[(k + (e.key === "ArrowRight" ? 1 : list.length - 1)) % list.length];
          if (next) setPreview(next.id);
        }
        if (e.key.startsWith("Arrow")) e.stopPropagation();
        return;
      }
      if (e.code === "Space" && !e.repeat) { down = performance.now(); moved = false; }
    };
    const onMove = (e: PointerEvent) => { if (down && e.buttons) moved = true; };
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !down) return;
      const quick = !moved && performance.now() - down < 350;
      down = 0;
      if (!quick || isTyping(e.target)) return;
      const first = flow.getNodes().filter((n) => n.selected).map((n) => canvasRef.current.items[n.id]).find(previewable);
      if (first) setPreview(first.id);
    };
    addEventListener("keydown", onDown, true);
    addEventListener("keyup", onUp, true);
    addEventListener("pointermove", onMove, true);
    return () => { removeEventListener("keydown", onDown, true); removeEventListener("keyup", onUp, true); removeEventListener("pointermove", onMove, true); };
  }, [flow, preview, previewList, previewable]);

  const onNodeContextMenu: NodeMouseHandler<CardNodeType> = useCallback((e, node) => {
    e.preventDefault();
    const ids = node.selected ? flow.getNodes().filter((n) => n.selected).map((n) => n.id) : [node.id];
    if (!node.selected) setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === node.id })));
    setMenu({ x: e.clientX, y: e.clientY, ids });
  }, [flow]);

  const onDrop = useCallback((e: ReactDragEvent) => {
    const anchorId = e.dataTransfer.getData(ANCHOR_DRAG);
    if (anchorId) {
      // an asset dragged from the library: one card with its main picture, named after it
      e.preventDefault();
      const a = anchors.find((x) => x.id === anchorId);
      const media = a?.refAssetIds.find((id) => assetMap.get(id)?.kind === "image");
      if (!a || !media) { toast({ tone: "info", text: t("canvas.assetNoPicture") }); return; }
      const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const asset = assetMap.get(media)!;
      const w = 240;
      const h = asset.width && asset.height ? Math.min(360, Math.round((w * asset.height) / asset.width)) : 135;
      void write({ put: [{ id: newId(canvasRef.current), kind: "image", x: Math.round(at.x), y: Math.round(at.y), w, h, media, text: a.name, from: [], by: "user", at: now() }] }, t("canvas.step.placedAsset", { name: a.name }));
      return;
    }
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const at = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    void takeFiles(e.dataTransfer.files, at);
  }, [anchors, assetMap, flow, takeFiles, toast, write]);

  // leaving a card: the plus stays a moment, so the pointer can get from the card to the plus
  const leaveCard = useCallback(() => {
    clearTimeout(unhover.current);
    unhover.current = setTimeout(() => { if (!plusHold.current) setHovered(null); }, 250);
  }, []);

  // the plus: one for the whole selection when several cards are selected; else for the card under the pointer (or the one selected)
  const plusCards = useMemo<CanvasItem[]>(() => {
    const ok = (id: string) => { const it = canvas.items[id]; return it && !isDraft(it) && !it.pending && editing !== id ? it : undefined; };
    if (selectedIds.length > 1) return selectedIds.map(ok).filter((i): i is CanvasItem => !!i);
    const focus = hovered ?? selectedIds[0];
    const one = focus ? ok(focus) : undefined;
    return one ? [one] : [];
  }, [canvas, editing, hovered, selectedIds]);
  // the plus and its lines stay while its menu is open (TapNow 图三)
  const plusVisible = plusCards.length > 0 && !openDraft && !menu && !newAt && !preview;
  const openCard = openDraft && canvas.items[openDraft] && isDraft(canvas.items[openDraft]!) ? canvas.items[openDraft]! : undefined;

  // a click on a placeholder opens its bar; with the bar open, Shift / ⌘ on another card adds it as a reference or drops it
  const onNodeClick: NodeMouseHandler<CardNodeType> = useCallback((e, node) => {
    const item = canvasRef.current.items[node.id];
    if (!item) return;
    const open = openDraft ? canvasRef.current.items[openDraft] : undefined;
    if (open && isDraft(open) && node.id !== open.id && (e.shiftKey || e.metaKey || e.ctrlKey)) {
      if (isDraft(item) || item.pending) return;
      const from = open.from.includes(item.id) ? open.from.filter((f) => f !== item.id) : [...open.from, item.id];
      void saveDraft(open.id, { from });
      return;
    }
    if (isDraft(item) && !(e.shiftKey || e.metaKey || e.ctrlKey)) setOpenDraft(item.id);
  }, [openDraft, saveDraft]);

  const empty = nodes.length === 0;
  // an empty canvas in a project that already has footage (首页「先多看几种」 with files): one click lays them out
  const single = selectedIds.length === 1 ? canvas.items[selectedIds[0]!] : undefined;

  return (
    <section
      className={`cnv tool-${tool}${libOpen ? " lib-open" : ""}`} aria-label={t("canvas.label")} ref={wrap} onDrop={onDrop}
      onPointerMove={(e) => { pointer.current = { x: e.clientX, y: e.clientY }; }}
      // double-click on blank canvas: the new-item menu (a text card's double-click edits it; the hand tool only pans)
      onDoubleClick={(e) => { if (tool === "select" && (e.target as HTMLElement).classList.contains("react-flow__pane")) openNew(e.clientX, e.clientY); }} onDragOver={(e) => { if (dragHasFiles(e) || e.dataTransfer.types.includes(ANCHOR_DRAG)) e.preventDefault(); }} data-testid="canvas-view">
      <ReactFlow<CardNodeType>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStart={onNodeDragStart}
        onNodeDragStop={onNodeDragStop}
        onNodeMouseEnter={(_, n) => { clearTimeout(unhover.current); setHovered(n.id); }}
        onNodeMouseLeave={leaveCard}
        onNodeClick={onNodeClick}
        onMove={(_, v) => wrap.current?.style.setProperty("--cnv-z", String(v.zoom))}
        onInit={(f) => wrap.current?.style.setProperty("--cnv-z", String(f.getZoom()))}
        onNodeDoubleClick={onNodeDoubleClick}
        onNodeContextMenu={onNodeContextMenu}
        onPaneClick={onPaneClick}
        onPaneContextMenu={(e) => { e.preventDefault(); openNew(e.clientX, e.clientY); }}
        onSelectionContextMenu={(e, picked) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, ids: picked.map((n) => n.id) }); }}
        onMoveEnd={onMoveEnd}
        defaultViewport={initial ?? { x: 40, y: 40, zoom: 1 }}
        minZoom={0.1}
        maxZoom={4}
        nodesConnectable={false}
        edgesFocusable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={["Shift", "Meta", "Control"]}
        selectionOnDrag={tool === "select"}
        panOnDrag={tool === "hand" ? true : [1]}
        panActivationKeyCode="Space"
        panOnScroll
        zoomOnPinch
        zoomActivationKeyCode={["Meta", "Control"]}
        zoomOnDoubleClick={false}
        onlyRenderVisibleElements
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={2} className="cnv-dots" />
        <RegionTitles regions={titles} act={regionActs} />
        <PlusWires cards={plusCards} visible={plusVisible} />
        <PlusButton cards={plusCards} visible={plusVisible} onOpen={onPlus} onHold={(h) => { plusHold.current = h; if (!h) leaveCard(); else clearTimeout(unhover.current); }} />
        {openCard && (
          <DraftBar card={openCard}>
            <GenBar
              key={openCard.id}
              pid={projectId}
              card={openCard}
              refs={openCard.from.map((id) => canvas.items[id]).filter((i): i is CanvasItem => !!i)}
              anchors={anchors}
              onSave={(patch) => saveDraft(openCard.id, patch)}
              onClose={() => setOpenDraft(null)}
              onStarted={(items) => {
                for (const id of items) selectNext.current.add(id);
                setNodes((ns) => ns.map((n) => ({ ...n, selected: items.includes(n.id) })));
              }}
            />
          </DraftBar>
        )}
        <NodeToolbar nodeId={selectedIds} isVisible={selectedIds.length > 0 && !editing && !menu && !openDraft} position={Position.Top} offset={10} className="cnv-bar" align="start">
          {usable(selectedIds).length > 0 && <button type="button" onClick={() => toTimeline(selectedIds)} title={t("canvas.toTimelineTip")}>{t("canvas.toTimeline")}</button>}
          {single?.media && <button type="button" onClick={() => download(single.id)}><I.download size={14} />{t("canvas.download")}</button>}
          {single?.kind === "text" && !single.pending && <button type="button" onClick={() => setEditing(single.id)}>{t("canvas.editText")}</button>}
          {selectedIds.length > 1 && <span className="cnv-count">{t("canvas.selected", { n: selectedIds.length })}</span>}
          <span className="cnv-sep" />
          <button type="button" aria-label={t("canvas.more")} title={t("canvas.moreTip")} onClick={(e) => setMenu({ x: e.clientX, y: e.clientY + 12, ids: selectedIds })}><I.more size={15} /></button>
        </NodeToolbar>
      </ReactFlow>
      {saving && <SaveAsset pid={projectId} cards={saving} onClose={() => setSaving(null)} />}
      {preview && previewable(canvas.items[preview]) && (() => {
        const item = canvas.items[preview]!;
        const a = assetMap.get(item.media!)!;
        const list = previewList(preview);
        return <CardPreview item={item} pid={projectId} asset={{ name: a.name, duration: a.duration }} index={Math.max(0, list.findIndex((i) => i.id === preview))} total={list.length} onClose={() => setPreview(null)} />;
      })()}
      {using?.what === "shot" && canvas.items[using.id]?.media && (
        <ShotPicker pid={projectId} card={using.id} video={assetMap.get(canvas.items[using.id]!.media!)?.kind === "video"} onClose={() => setUsing(null)} />
      )}
      {using?.what === "frame" && canvas.items[using.id]?.media && (
        <FrameGrab pid={projectId} card={using.id} media={canvas.items[using.id]!.media!} duration={assetMap.get(canvas.items[using.id]!.media!)?.duration ?? 0} onClose={() => setUsing(null)} />
      )}
      {spentNote && <div className="cnv-note" role="status" aria-live="polite">{spentNote}</div>}
      {empty && (
        <div className="cnv-empty" aria-live="polite">
          <State title={t("canvas.emptyTitle")}>{t("canvas.emptyHint")}</State>
        </div>
      )}
      {plusAt && (
        <ContextMenu
          x={plusAt.x}
          y={plusAt.y}
          onClose={() => setPlusAt(null)}
          items={[
            // several cards: the menu says they all go in (like TapNow's "Generate from all selected")
            ...(plusAt.ids.length > 1 ? [{ label: t("canvas.fromSelected", { n: plusAt.ids.length }), disabled: true, onSelect: () => undefined }, "divider" as const] : []),
            ...GEN_KINDS.map((k) => {
              const Icon = I[k.icon];
              return { label: k.name, icon: <Icon size={15} />, hint: kindCost(k), onSelect: () => { const ids = plusAt.ids; setPlusAt(null); void createDraft(k.kind, ids); } };
            }),
          ]}
        />
      )}
      {newAt && (
        <ContextMenu
          x={newAt.x}
          y={newAt.y}
          onClose={() => setNewAt(null)}
          items={newMenuItems({
            onGen: (kind) => { const at = newAt.at; setNewAt(null); setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n))); void createDraft(kind, [], { point: at }); },
            onText: () => { const at = newAt.at; setNewAt(null); void addText(at); },
            onUpload: () => { uploadAt.current = newAt.at; setNewAt(null); fileInput.current?.click(); },
            onPaste: () => { const at = newAt.at; setNewAt(null); void pasteFromMenu(at); },
          })}
        />
      )}
      {<CanvasTools tool={tool} onTool={setTool} onUpload={() => fileInput.current?.click()} zoom={zoom} onZoom={(z) => void flow.zoomTo(z, { duration: 150 })} onFitAll={fitAll} onFitSelected={fitSelected} hasSelection={selectedIds.length > 0} />}
      <input ref={fileInput} type="file" multiple accept="video/*,image/*,audio/*" hidden onChange={(e) => { const f = e.target.files; const at = uploadAt.current ?? centre(); uploadAt.current = null; if (f?.length) void takeFiles(Array.from(f), at); e.target.value = ""; }} />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.ids)} onClose={() => setMenu(null)} />}
    </section>
  );
}
