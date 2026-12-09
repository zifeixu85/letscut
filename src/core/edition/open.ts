import type { EngineTexts, GoldenSet } from "./types.ts";

/**
 * The build for other people (内测, docs/keys.md): no platform, no local voice toolkit. Cloud features use the user's
 * own keys only. The default of the edition slot `@aicut/edition-core` (scripts/edition-slots.mjs): what every build
 * gets unless private/ is in the checkout.
 */

export const EDITION_NAME: "private" | "share" = "share";

export const DEFAULT_PLATFORM_URL: string | null = null;

export const VOICE_TOOLKIT: { home: string[]; homeEnv: string; scripts: string[][] } | null = null;

/** The 16:9 「现场手记」 engine's fixed texts, with a made-up channel (a community coffee shop) in place of anyone's own. */
export const FIELDNOTES_ENGINE: EngineTexts = {
  opener: {
    tag: "现场手记 · 长篇讲解", title: ["一间小店", "怎么活下来？"], sub: "一家社区咖啡馆第一年的复盘",
    pills: ["约 20 分钟", "6 个部分", "虚构案例 · 仅作示例"], words: ["选址", "客流", "定价", "复购", "社群", "供应链", "现金流", "复盘"],
    cta: "建议先收藏", ctaSub: "内容比较多，慢慢看",
  },
  toc: { guideTags: [{ label: "店主重点", hot: true, chapters: [2, 3, 4] }, { label: "想开店先看", hot: false, chapters: [1, 5] }] },
  bars: { source: "样本：虚构数据，仅作示例" },
  end: {
    title: "我是林夏", keysLabel: "这条视频的 6 句话", cta: "收藏 · 关注 · 留言聊聊",
    keys: ["先算清楚账，再谈情怀", "客流看时段，不看总数", "复购比拉新便宜", "定价跟着成本走", "社群是慢功夫", "现金流是第一条命"],
  },
  orb: { name: "林夏", note: "AI 配音" },
  folder: { name: "「现场手记」", example: "~/Movies/my-series/long16x9", cleanAudio: "narration-clean" },
};

/** No golden samples come with the open build: point AICUT_GOLDEN_DIR at your own and list them here. */
export const GOLDEN: GoldenSet = { root: "", samples: [] };

/** Names the build for other people writes as a neutral word (scripts/share-edition.mjs): none in the open edition. */
export const OWNER_NAMES: readonly string[] = [];
