import { Handle, NodeResizer, Position, useStore, type Node, type NodeProps } from "@xyflow/react";
import { memo, useEffect, useRef, useState } from "react";
import { INTERRUPTED, isDraft, STOPPED, type CanvasItem } from "../../core/canvas/model.ts";
import { fmt, t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { mediaUrl } from "../lib/api.ts";
import { AudioRow, VideoThumb } from "../components/MediaPreview.tsx";

/** 一张卡：图片、视频、代码视频放画面，声音放波形，文本放字。平时没有框、没有按钮。 */

export interface CardData extends Record<string, unknown> {
  item: CanvasItem;
  pid: string;
  /** 素材的名字和长度；素材已经从项目里删了是 null */
  asset: { name: string; duration: number; width?: number; height?: number; seeThrough?: boolean } | null;
  /** 播放：打开大图预览（素材面板那个弹出播放器） */
  onPreview: (id: string) => void;
  caption: { name: string; origin: string };
  /** 一组的第一张：卡上面写组的标题 */
  groupTitle?: string;
  editing: boolean;
  onTextDone: (id: string, text: string) => void;
  onResized: (id: string, rect: { x: number; y: number; w: number; h: number }) => void;
  /** 占位卡：打开它的生成框 */
  onOpenDraft: (id: string) => void;
  /** 生成中的卡：停下这一组 */
  onStop: (group: string) => void;
  /** 这一组停得下来：只花 token 的能停；花积分的已经扣了，停不下来 */
  stoppable: boolean;
  /** 没做成的卡：照原来那句话再来一次（重试）/ 删掉 */
  onRedo: (id: string) => void;
  onRemove: (id: string) => void;
  /** 做这张时用的资产后来改过（名字）：卡角标「资产改过」，不重做 */
  changed: string[];
  /** 代码视频做到哪一步了 */
  step?: string;
  /** 一叠露出来的那张：下面还收着几张（旧版 / 重做的几版），点角标铺开、再点收回 */
  stack?: { key: string; count: number; old: boolean; open: boolean };
  onStack?: (key: string) => void;
}
export type CardNodeType = Node<CardData, "card">;

const draftKind = (k: string): string => (k === "image" || k === "video" || k === "code" || k === "text" ? t(`canvas.kind.${k}`) : t("canvas.draftGeneric"));

/** 占位卡：还没发出去。虚线框、淡底，写着种类和「还没生成」，和「生成中」「没做出来」分得开 */
function Draft({ item, onOpen }: { item: CanvasItem; onOpen: (id: string) => void }) {
  const words = item.draft!.prompt.trim();
  return (
    <div className="cnv-draft" title={t("canvas.draftTip")}>
      <b>{draftKind(item.kind)}</b>
      <span className="cnv-draft-state">{t("canvas.draftState")}</span>
      {words && <span className="cnv-draft-words">{words}</span>}
      <button type="button" className="cnv-stop nodrag" onClick={(e) => { e.stopPropagation(); onOpen(item.id); }}>{t("canvas.draftContinue")}</button>
    </div>
  );
}

/** 画布缩到这以下：不再滑动看画面，只放封面（卡片太小，看不清也不该加载胶片条） */
const SCRUB_ZOOM = 0.5;

function Picture({ item, pid, asset, onStop, stoppable, onRedo, onRemove, step, onPreview }: Pick<CardData, "item" | "pid" | "asset" | "onStop" | "stoppable" | "onRedo" | "onRemove" | "step" | "onPreview">) {
  const sharp = useStore((s) => s.transform[2] >= SCRUB_ZOOM);
  if (item.pending) {
    return (
      <div className="cnv-hold" title={stoppable ? undefined : t("canvas.cannotStop")}>
        <i className="spin" />{step ?? t("canvas.making")}
        {item.group && stoppable && <button type="button" className="cnv-stop nodrag" onClick={(e) => { e.stopPropagation(); onStop(item.group!); }}>{t("canvas.stop")}</button>}
      </div>
    );
  }
  if (item.error) {
    return (
      <div className="cnv-hold err" title={item.error}>
        {/* the words of docs/glossary.md §7: 「没做成：原因」, or 「上次没做完，可以重试」 for one nobody finished */}
        {item.error === INTERRUPTED ? <b>{t("task.interrupted")}</b> : item.error === STOPPED ? <b>{t("canvas.stopped")}</b> : <><b>{t("canvas.notMade")}</b><span>{item.error}</span></>}
        <span className="cnv-err-acts">
          {item.group && <button type="button" className="cnv-stop nodrag" onClick={(e) => { e.stopPropagation(); onRedo(item.id); }}>{t("task.retry")}</button>}
          <button type="button" className="cnv-stop nodrag" onClick={(e) => { e.stopPropagation(); onRemove(item.id); }}>{t("canvas.remove")}</button>
        </span>
      </div>
    );
  }
  if (item.media && !asset) return <div className="cnv-hold" title={t("canvas.mediaGoneTip")}>{t("canvas.mediaGone")}</div>;
  if (!item.media) return <div className="cnv-hold">{item.kind === "code" ? t("canvas.kind.code") : t("canvas.emptyCard")}</div>;
  // the same pieces as the media panel: a waveform row for sound, a thumbnail that scrubs through the filmstrip for video
  if (item.kind === "audio") return asset ? <AudioRow id={`canvas:${item.id}`} url={mediaUrl(pid, item.media)} name={asset.name} duration={asset.duration} peaks={{ kind: "asset", projectId: pid, assetId: item.media }} className="cnv-audio" /> : null;
  if (item.kind !== "image" && asset) {
    return (
      <VideoThumb
        // a see-through animation (motion graphic): its middle frame over a checkerboard, not the black first frame
        poster={asset.seeThrough ? `/api/canvas/${encodeURIComponent(pid)}/thumb/${encodeURIComponent(item.media)}.jpg` : mediaUrl(pid, item.media, "poster.jpg")}
        // zoomed far out: the poster only (no scrubbing, no filmstrip loaded); a see-through one has no filmstrip (its frames come out black)
        {...(sharp && !asset.seeThrough ? { strip: mediaUrl(pid, item.media, "strip.jpg") } : {})}
        duration={asset.duration}
        aspect={asset.width && asset.height ? asset.width / asset.height : 16 / 9}
        title={asset.name}
      >
        {/* a click on the card selects it (the canvas), so playing is this button, a double-click or Space */}
        <button type="button" className="vthumb-play cnv-thumb-play nodrag" aria-label={t("canvas.play", { name: asset.name })} title={t("canvas.playTip")}
          onClick={(e) => { e.stopPropagation(); onPreview(item.id); }} onDoubleClick={(e) => e.stopPropagation()}>
          <I.play size={14} />
        </button>
      </VideoThumb>
    );
  }
  // a picture card shows the cached thumbnail (360 high, /media/…/poster.jpg), not the 1920-wide original; the preview opens the original
  return <img src={mediaUrl(pid, item.media, "poster.jpg")} alt="" draggable={false} decoding="async" loading="lazy" />;
}

function TextBody({ item, editing, onDone }: { item: CanvasItem; editing: boolean; onDone: (text: string) => void }) {
  const [draft, setDraft] = useState(item.text ?? "");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    setDraft(item.text ?? "");
    const el = ref.current;
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  }, [editing, item.text]);
  if (!editing) return <><span className="cnv-kind">{t("canvas.textKind")}</span><div className="cnv-text" data-user-content>{item.text || <span className="cnv-dim">{t("canvas.textPlaceholder")}</span>}</div></>;
  return (
    <textarea
      ref={ref}
      className="cnv-text nodrag nowheel"
      aria-label={t("canvas.textLabel")}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onDone(draft)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) (e.target as HTMLTextAreaElement).blur();
      }}
    />
  );
}

function CardNodeImpl({ data, selected }: NodeProps<CardNodeType>) {
  const { item, pid, asset, caption, groupTitle, editing } = data;
  const keepRatio = item.kind === "image" || item.kind === "video" || item.kind === "code";
  return (
    <>
      <NodeResizer
        isVisible={selected && !editing}
        keepAspectRatio={keepRatio}
        minWidth={80}
        minHeight={item.kind === "audio" ? 48 : 40}
        color="var(--accent)"
        handleClassName="cnv-handle"
        lineClassName="cnv-line"
        onResizeEnd={(_, p) => data.onResized(item.id, { x: p.x, y: p.y, w: p.width, h: p.height })}
      />
      <Handle type="target" position={Position.Left} isConnectable={false} className="cnv-port" />
      <Handle type="source" position={Position.Right} isConnectable={false} className="cnv-port" />
      {groupTitle && <div className="cnv-group" title={groupTitle}>{groupTitle}</div>}
      <div className={`cnv-card k-${item.kind}${selected ? " sel" : ""}`} data-testid={`card-${item.id}`}>
        {data.stack && data.stack.count > 0 && (
          <button type="button" className={`cnv-stack nodrag${data.stack.open ? " open" : ""}`} aria-expanded={data.stack.open}
            title={data.stack.open ? t("canvas.stackClose") : t("canvas.stackOpen")} onClick={(e) => { e.stopPropagation(); data.onStack?.(data.stack!.key); }}>
            {data.stack.old ? t("canvas.stackOld", { n: data.stack.count }) : t("canvas.stackMore", { n: data.stack.count })}
          </button>
        )}
        {data.changed.length > 0 && <span className="cnv-changed" title={t("canvas.assetChangedTip", { names: fmt.list(data.changed.map((name) => t("common.quoted", { name }))) })}>{t("canvas.assetChanged")}</span>}
        {/* a text card still being written, or one that failed, shows the same waiting / failed state as the others */}
        {isDraft(item) ? <Draft item={item} onOpen={data.onOpenDraft} /> : item.kind === "text" && !item.pending && !item.error ? <TextBody item={item} editing={editing} onDone={(text) => data.onTextDone(item.id, text)} /> : <Picture item={item} pid={pid} asset={asset} onStop={data.onStop} stoppable={data.stoppable} onRedo={data.onRedo} onRemove={data.onRemove} step={data.step} onPreview={data.onPreview} />}
      </div>
      {item.kind !== "text" && !isDraft(item) && <div className="cnv-cap">
        <span data-user-content>{caption.name}</span>
        {caption.origin && <span className="cnv-dim"> · {caption.origin}</span>}
        {item.used?.length ? <span className="cnv-used" title={t("canvas.usedTip")}>{t("canvas.usedIn", { places: fmt.list(item.used) })}</span> : null}
      </div>}
    </>
  );
}

export const CardNode = memo(CardNodeImpl);
