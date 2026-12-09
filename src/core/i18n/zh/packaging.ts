/** packaging workbench (src/workbenches/package/web) */
export const packaging = {
  "settings.captionsTitle": "视频里已经有字幕时",
  "settings.captionsHint": "分析视频时，AI 会看画面里有没有烧进去的字幕。两层字幕看起来很怪，所以默认把我们生成的字幕关掉（只是隐藏，随时能在方案里打开）。",
  "settings.captionsLabel": "已有字幕时",
  "settings.captionsHide": "自动关掉我们的字幕",
  "settings.captionsHideTip": "自动关掉：分析发现画面里有字幕，就隐藏我们的字幕轨",
  "settings.captionsKeep": "保留，我在方案里决定",
  "settings.captionsKeepTip": "保留：字幕轨不动，在方案的「字幕」一栏自己决定",
  "settings.styleTitle": "默认包装风格",
  "settings.styleHint": "新方案先用这个风格；「风格」那一步随时能换。选「AI 推荐」就按视频内容挑。",
  "settings.style": "风格",
  "settings.styleLabel": "默认包装风格",
  "settings.styleAuto": "AI 推荐",
  "settings.styleOption": (p: { name: string; hint: string }) => `${p.name}：${p.hint}`,
};
