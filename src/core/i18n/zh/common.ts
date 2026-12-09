import { BRAND } from "../brand.ts";

/** words used all over the interface (buttons, dialogs, requests) */
export const common = {
  close: "关闭",
  closeEsc: "关闭（Esc）",
  cancel: "取消",
  properties: "属性",
  /** the suggestion the AI puts first */
  recommended: "推荐",
  /** a name in quotes: 「X」 / “X” */
  quoted: (p: { name: string }) => `「${p.name}」`,
  default: "（默认）",
  noFeature: `本机服务还没有这个功能，请更新 ${BRAND}`,
  requestFailed: (p: { status: number }) => `请求失败（${p.status}）`,
  changed: "已经变了，刷新后再试",
  readOnlyStop: `这个项目是新版本的 ${BRAND} 做的，这里只能看、不能改。更新 ${BRAND} 后就能改了`,
  justNow: "刚刚",
  minutesAgo: (p: { n: number }) => `${p.n} 分钟前`,
  hoursAgo: (p: { n: number }) => `${p.n} 小时前`,
  offline: `连不上本机服务，${BRAND} 还开着吗？`,
  payInWindow: `请到 ${BRAND} 窗口里确认`,
  payInWindowWhy: `请到 ${BRAND} 窗口里确认：会花钱的操作只能在应用窗口里点（防止 AI 自己确认）`,
  stepLocked: (p: { desc: string }) => `${p.desc}（先完成前一步）`,
};
