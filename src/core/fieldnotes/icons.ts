/**
 * Hand-drawn line icons (24×24) of the 「现场手记」 look, ported from the 16:9 engine (player/icons.js). Every
 * path can be drawn stroke by stroke with the `.dr` animation.
 */

export const ICONS: Record<string, string> = {
  spark: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18",
  wrench: "M14.5 6.5a4 4 0 0 0-5.3 5.3L4 17l3 3 5.2-5.2a4 4 0 0 0 5.3-5.3l-2.6 2.6-2.4-.6-.6-2.4z",
  db: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7M10 14l2 3 2-3",
  people: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5M16.5 4.3a3.5 3.5 0 0 1 0 6.4M18 13.8c2.2.8 3.5 3 3.5 5.7",
  coins: "M4 7c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5-2.7 2.5-6 2.5S4 8.4 4 7zM4 7v4c0 1.4 2.7 2.5 6 2.5M4 11v4c0 1.4 2.7 2.5 6 2.5M16 7v3M14 13.5c0-1.4 2.7-2.5 6-2.5M14 13.5c0 1.4 2.7 2.5 6 2.5s0-0 0 0M14 13.5v4c0 1.4 2.7 2.5 6 2.5M20 11v9",
  handshake: "M2 12l4-4 4 2 3-2 3 1 6 4M2 12l5 5c.8.8 2 .8 2.8 0l.6-.6M22 13l-5 5c-.8.8-2 .8-2.8 0L10 14M13 10l-3 3c-.6.6-.6 1.4 0 2s1.4.6 2 0l2-2",
  warning: "M12 3L2 20h20L12 3zM12 10v4M12 17v.5",
  chip: "M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 15h6M9 18h4",
  docs: "M8 3h8l4 4v11H8zM16 3v4h4M4 7v14h11M11 11h6M11 14h6",
  chat: "M4 5h16v10H9l-5 4V5zM8 9h8M8 12h5",
  books: "M4 4h5v16H4zM9 4h5v16H9zM15 5l4-1 3 15-4 1zM5.5 8h2M10.5 8h2",
  hub: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 9V4M12 20v-5M9.4 13.5L5 16M14.6 10.5L19 8M9.4 10.5L5 8M14.6 13.5L19 16M12 3.5v0M5 7.5v0",
  finger: "M8 21c-1-2-1.5-4-1.5-6.5a5.5 5.5 0 0 1 11 0c0 1.5-.2 3-.5 4.5M12 21c-.6-2-1-4-1-6.5a1 1 0 0 1 2 0c0 2 .3 4 .8 6M5 9a8 8 0 0 1 14 0M3.5 13a8.5 8.5 0 0 1 .5-3M20.5 13a8.5 8.5 0 0 0-.5-3",
  loop: "M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5",
  userloop: "M12 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 16c.5-2 2-3 4-3s3.5 1 4 3M3 12a9 9 0 0 1 15.4-6.4M21 12a9 9 0 0 1-15.4 6.4M18.5 3v3h-3M5.5 21v-3h3",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM16 8l4-4M18 4h2v2",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L21 21M8 10.5h5M10.5 8v5",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5",
  flow: "M3 6h5v5H3zM16 13h5v5h-5zM8 8.5h4a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2M13 13.5l1 2 2-1",
  briefcase: "M3 8h18v12H3zM8 8V5h8v3M3 13h18M11 12h2v2h-2z",
  rocket: "M12 3c3 2 5 5.5 5 9.5L15 16H9l-2-3.5C7 8.5 9 5 12 3zM12 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM9 16l-2 4 3-1M15 16l2 4-3-1",
  horse: "M7.5 21l1-6.5C6.5 13 5.5 10 6.5 7L9.5 3.5l1.5 2C14 5 17 6.5 18 9.5l2 4c.5 1.5-.5 2.5-2 2l-3.5-1.5L13.5 21M10.5 8.5h.01M7 10.5l11 4.5M14 6.5L12 4",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3zM8.5 12l2.5 2.5 4.5-5",
  stamp: "M9 3h6v6l2 2v3H7v-3l2-2V3zM5 17h14v3H5z",
  chart: "M4 20V4M4 20h16M8 17v-5M12 17V8M16 17v-8M20 17v-3",
  check: "M4 12.5l5 5L20 6.5",
  x: "M6 6l12 12M18 6L6 18",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9L12 3z",
  bookmark: "M6 3h12v18l-6-4-6 4V3z",
  phone: "M7 2h10v20H7zM10.5 18.5h3",
  factory: "M3 21V10l5 3V10l5 3V10l5 3V4h3v17zM7 17h2M11 17h2M15 17h2",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .3-1.2-1.6.4-2-3-1-.9 1.8h-2L10.4 2.7l-3 1 .4 2L6.6 7.3 4.6 7l-1 3 2 1v2l-2 1 1 3 2-.3 1.2 1.6-.4 2 3 1 .9-1.8h2l.9 1.8 3-1-.4-2 1.2-1.6 2 .3 1-3-2-1z",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  compass: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM15.5 8.5l-2 5-5 2 2-5 5-2z",
  paper: "M5 4h14v16H5zM8 8h8M8 11h8M8 14h5",
  lock: "M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11M12 15v2",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
};

const ICON_WORDS: Array<[RegExp, string]> = [
  [/产品经理/, "layers"], [/运营/, "trend"], [/设计/, "compass"], [/培训|顾问|认知/, "bulb"], [/工程师|开发|编程/, "chip"], [/大会|沙龙|分享/, "chat"], [/Datawhale|成员|案例/, "bookmark"],
  [/钱|费|收费|报价|GMV|人日|成本|价格|金额/, "coins"], [/信任|合作|伙伴/, "handshake"], [/风险|坑|无底洞|教训|反面|担心|替代/, "warning"],
  [/数据|中台|后台/, "db"], [/工具|装|电脑|配置/, "wrench"], [/老板|企业主/, "person"], [/员工|团队|岗位|人多|人才|小团队/, "people"],
  [/模型|AI|Agent|智能体/, "chip"], [/流程|工作流|SOP|链路/, "flow"], [/内容|笔记|文案|小红书/, "doc"], [/知识|经验|方法/, "books"],
  [/诊断|问题|看到|现场/, "search"], [/场景|路径|选/, "target"], [/循环|迭代|反馈|结果/, "loop"], [/行业|大厂|市场/, "factory"],
  [/介绍|身份|OPC|自己/, "bookmark"], [/规范|Harness|标准|跑通/, "shield"], [/时间|长期|阶段/, "clock"], [/产品|形态|壳/, "layers"],
  [/网址|入口|聊天|飞书/, "phone"], [/目标|判断/, "compass"], [/门槛|值钱|价值/, "trend"],
];

/** Icon that fits a text, by keywords ("spark" when nothing matches). */
export function pickIcon(text: string): string {
  for (const [re, name] of ICON_WORDS) if (re.test(text)) return name;
  return "spark";
}

export const TERM_ICON: Record<string, string> = { FDE: "briefcase", Prompt: "chat", Context: "docs", "Knowledge Base": "books", 数据中台: "hub", Personalization: "finger", Harness: "horse", Loop: "loop", "Human in the Loop": "userloop" };

/** SVG of an icon; `draw` traces it stroke by stroke starting at `delay` seconds. */
export function icon(name: string, o: { draw?: boolean; delay?: number; cls?: string } = {}): string {
  const d = ICONS[name] ?? ICONS.spark!;
  return `<svg class="ico ${o.cls ?? ""}" viewBox="0 0 24 24"><path d="${d}" pathLength="1" ${o.draw ? `class="dr" style="--d:${o.delay ?? 0.2}s"` : ""}/></svg>`;
}

