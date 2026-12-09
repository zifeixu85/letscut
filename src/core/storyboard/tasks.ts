/**
 * 分镜的后台任务叫什么、指着什么（服务端在 src/workbenches/storyboard/tasks.ts 里定义和查，页面用 useJobs 按这些名字取）。
 * 都推到项目这个主题上（一个项目一份分镜）。
 */

export const SB = {
  /** AI 写的事：出方向、按方向写分镜、按一句话改（重启后标「上次没做完，可以重试」） */
  write: "storyboard.write",
  /** 每镜一张示意图（重启后接着出：出过的不再出） */
  stills: "storyboard.stills",
  /** 挑方向时每个方向写分镜、出第 1 镜的示意图（重启后接着出） */
  sample: "storyboard.sample",
  /** 生成成品 */
  film: "storyboard.film",
  /** 换声音、换转场以后再导出一次 */
  export: "storyboard.export",
  /** 单独做一镜的动画 */
  shot: "storyboard.shot",
} as const;

export const SB_KINDS: readonly string[] = Object.values(SB);

/** a shot's tasks point at it */
export const shotRef = (shotId: string): string => `shot:${shotId}`;
export const shotOfRef = (ref: string | undefined): string | undefined => (ref?.startsWith("shot:") ? ref.slice(5) : undefined);

/**
 * AI 写的事（出方向、写分镜、按话改）碰到本机 AI 没有动静（StalledError）时自动重来一次：
 * 重来的这一整次，任务上都是这一句（页面照着显示）。曾经模型想完以后回答一直没来，干等了 20 分钟。
 */
export const WRITE_RETRYING = "AI 没有回应，正在重来";
/** 重来了还是没动静：没做成的原因 */
export const WRITE_STALLED_TWICE = "本机 AI 两次都没有回应，可能是网络问题，可以稍后重试";
