import { useEffect } from "react";
import type { CanvasItem } from "../../core/canvas/model.ts";
import { clock } from "../../core/diff.ts";
import { VideoPopover } from "../components/MediaPreview.tsx";
import { mediaUrl } from "../lib/api.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 画布上的播放只做画布特有的部分；缩略图滑动看画面、弹出播放器、声音的波形都用素材面板那一套
 * （src/web/components/MediaPreview.tsx：VideoThumb、VideoPopover、AudioRow），卡片上怎么用见 ./CardNode.tsx。
 * 这里：大图预览怎么开（选中轻按空格、双击、点播放键，CanvasView 管）、左右键换哪一张、减少动态效果时不自动播。
 */

export const reducedMotion = (): boolean => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

interface MediaInfo { name: string; duration: number }

/** 大图预览：素材面板那个弹出播放器；图片看原图，视频、声音能拖进度 */
export function CardPreview({ item, pid, asset, index, total, onClose }: { item: CanvasItem; pid: string; asset: MediaInfo; index: number; total: number; onClose: () => void }) {
  const image = item.kind === "image";
  // the shared player starts playing on its own; with reduced motion it waits for a click
  useEffect(() => {
    if (image || !reducedMotion()) return;
    const t = setTimeout(() => document.querySelector<HTMLVideoElement>(".vpop video")?.pause(), 0);
    return () => clearTimeout(t);
  }, [image, item.id]);
  return (
    <VideoPopover
      key={item.id}
      src={mediaUrl(pid, item.media!)}
      image={image}
      {...(item.kind === "video" || item.kind === "code" ? { poster: mediaUrl(pid, item.media!, "poster.jpg") } : {})}
      title={item.text || asset.name}
      meta={<>{image ? "" : clock(asset.duration)}{total > 1 ? ` · ${t("canvas.preview", { at: String(index + 1), total })}` : ""} · {t("canvas.previewClose")}</>}
      onClose={onClose}
    />
  );
}
