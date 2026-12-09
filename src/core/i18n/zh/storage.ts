import { BRAND } from "../brand.ts";

/** 设置 › 清理空间 (src/web/storage/) */
export const storage = {
  title: "清理空间",
  recalc: "重新计算",
  summaryWith: (p: { size: string }) => `${BRAND} 的数据共 ${p.size}。清理的内容会移到废纸篓，清空废纸篓后才释放空间。`,
  summary: "清理的内容会移到废纸篓，清空废纸篓后才释放空间。",
  calculating: "正在计算，要读一遍剪映草稿，第一次需要几秒…",
  prores: "剪映用的 ProRes 副本",
  proresFree: "没有草稿在用，以后导出到剪映时会自动重做。",
  proresFreeInUse: (p: { size: string }) => `没有草稿在用，以后导出到剪映时会自动重做。另有 ${p.size} 正被草稿使用，不会动。`,
  tools: "AI 装的工具",
  toolsHint: "AI 在项目里装的 Python 环境和下载缓存，用到时 AI 会重新装。",
  exports: "导出的成片",
  exportsHint: "每个版本都留着，软件不会自动删。要删就到项目的导出记录里删。",
  cache: "缓存",
  cacheHint: "缩略图、波形和配音缓存。有些剪映草稿要用，这里不清理。",
  toTrash: "移到废纸篓",
  clean: "清理",
  cleaning: "清理中…",
  done: (p: { size: string }) => `已把 ${p.size} 移到废纸篓，清空废纸篓后才释放空间。`,
  // why cleaning waits (src/server/storage.ts)
  "server.exporting": "正在导出到剪映，等它完成后再清理",
  "server.chatting": "有 AI 正在工作，等它完成后再清理",
  "server.cleaning": "正在清理，请稍等",
  "server.noDraftsFolder": "没有找到剪映的草稿文件夹，不知道草稿用了哪些副本，这次先不清理",
  "server.unreadDrafts": (p: { n: number }) => `有 ${p.n} 个剪映草稿读不了，不知道草稿用了哪些副本，这次先不清理`,
};
