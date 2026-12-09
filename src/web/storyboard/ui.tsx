import type { CSSProperties, ReactNode } from "react";
import type { Shot, Storyboard } from "../../core/storyboard/model.ts";
import { mediaUrl } from "../lib/api.ts";
import type { ShotNow } from "./api.ts";
import type { Face, Strip } from "./face.ts";
import { useEditor } from "../lib/store.ts";

/** 分镜看法的小工具：秒数、提示、风格颜色、一镜的画面 */

export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
export const secs = (n: number): string => `${Math.round(n * 2) / 2} 秒`;
export const pad = (n: number): string => String(n).padStart(2, "0");

export function toast(text: string, tone: "info" | "ok" | "error" | "ai" = "info"): void {
  useEditor.getState().toast({ tone, text });
}

/** 画幅 → CSS 的宽高比 */
export const aspectOf = (ratio: string): string => (ratio === "16:9" ? "16 / 9" : ratio === "1:1" ? "1 / 1" : "9 / 16");

/** 这条片子（或一个方向）的风格颜色和字体：画面还没做时按它画个样子 */
export function styleLook(style: Storyboard["style"] | undefined): CSSProperties {
  const c = style?.colors;
  return {
    ["--sbv-bg" as string]: c?.bg ?? "#0f1c3a",
    ["--sbv-ink" as string]: c?.ink ?? "#f3efe7",
    ["--sbv-main" as string]: c?.main ?? "#f4c95d",
    ["--sbv-font" as string]: style?.fonts?.display ?? "var(--font-ui)",
  };
}

/** 一镜画好了吗（画好了就有素材，能看封面、能播） */
export const madeAsset = (s: Shot): string | null => (s.clip.assetId && s.clip.status !== "failed" ? s.clip.assetId : null);

/** 停在哪一帧当这一镜的样子：字都出来了的时候（镜头的六成处），不用开头那帧（东西还没进场） */
const holdAt = (seconds: number): number => Math.max(0, Math.min(seconds * 0.6, seconds - 0.3));

/** 鼠标移上去从头播这一镜（静音），移开停回那一帧 */
const playOnHover = {
  onMouseEnter: (e: React.MouseEvent<HTMLElement>) => { const v = e.currentTarget.querySelector("video"); if (v) { v.currentTime = 0; void v.play().catch(() => {}); } },
  onMouseLeave: (e: React.MouseEvent<HTMLElement>) => { const v = e.currentTarget.querySelector("video"); if (v) { v.pause(); v.currentTime = Number(v.dataset.hold ?? 0); } },
};

/** 多久以前，给人看的：刚才、10 分钟前、2 小时前、11月12日 */
export function ago(iso: string, at = Date.now()): string {
  const s = Math.max(0, (at - Date.parse(iso)) / 1000);
  if (s < 60) return "刚才";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86_400) return `${Math.floor(s / 3600)} 小时前`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 多久，给人看的：不到 1 分钟、4 分钟 */
export const minutes = (seconds: number): string => (seconds < 60 ? "不到 1 分钟" : `${Math.round(seconds / 60)} 分钟`);

const STEP_SAY: Record<NonNullable<ShotNow["step"]>, string> = {
  write: "写画面", sample: "出小样", review: "自己检查", fix: "改问题", render: "渲成片", hook: "查开头 3 秒",
};

/** 正在做动画的这一镜到哪了：「第 2/3 轮 · 自己检查」和「已经 4 分钟」（看不出在生成，以为没动） */
export function nowSay(now: ShotNow | undefined, at = Date.now()): { what: string; took?: string } {
  if (!now) return { what: "正在做动画" };
  const s = (at - Date.parse(now.since)) / 1000;
  const took = s < 60 ? "刚开始" : `已经 ${minutes(s)}`;
  return { what: now.round && now.step ? `第 ${now.round}/${now.of ?? now.round} 轮 · ${STEP_SAY[now.step]}` : "正在做动画", took };
}

/** 画面下面那一条：一条光（扫过、呼吸、红），下面一两行字（短卡片上一行放不下，做了多久另起一行）。below：列表的缩略图太窄，整条放在图下面 */
export function StripView({ strip, below = false }: { strip: Strip; below?: boolean }) {
  const said = strip.say ? { what: strip.say } : nowSay(strip.now);
  return (
    <span className={`sbv-wait ${strip.tone} ${below ? "below" : ""}`} role="status" data-testid="sbv-wait">
      <span className="bar" aria-hidden="true"><i /></span>
      <span className="say">{said.what}</span>
      {said.took && <span className="say took">{said.took}</span>}
    </span>
  );
}

/**
 * 一镜的画面（faceOf 定的样子）：动画做好了就是这一镜本身（停在字都出来的那一帧，鼠标移上去播）；有示意图就是那张静图；
 * 都没有时按风格颜色写出画面上的字（字在偏上），下面一条说它在出、在排队，或为什么没放图。
 */
export function ShotFace({ board, shot, aspect, face, children }: { board: Pick<Storyboard, "projectId" | "style">; shot: Shot; aspect: string; face: Face; children?: ReactNode }) {
  const hold = holdAt(shot.seconds);
  const pictured = Boolean(face.clip || face.still);
  return (
    <span className={`sbv-face ${pictured ? "" : "draft"} ${face.dim ? "dim" : ""} ${aspect === "9 / 16" ? "tall" : ""}`} style={{ aspectRatio: aspect, ...styleLook(board.style) }} {...(face.clip ? playOnHover : {})}>
      {face.clip
        ? <video src={`${mediaUrl(board.projectId, face.clip)}#t=${hold.toFixed(2)}`} data-hold={hold} muted playsInline preload="metadata" aria-hidden="true" />
        : face.still
          ? <img src={mediaUrl(board.projectId, face.still)} alt="" draggable={false} />
          : <span className="sbv-lines">{(shot.lines.length ? shot.lines : [shot.narration.slice(0, 12)]).map((l, i) => <span key={i}>{l}</span>)}</span>}
      {face.strip && <StripView strip={face.strip} />}
      {face.tag && <span className="sbv-tag still" data-testid="sbv-still-tag">示意图</span>}
      {face.bad && <span className="sbv-tag bad">{face.bad}</span>}
      {children}
    </span>
  );
}
