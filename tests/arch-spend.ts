/**
 * 花钱清单（只在窗口里确认）。tests/arch-money.test.ts 拿它对代码：
 * - SINKS：每个直接扣费的文件（调 countSpend、付费 speak、keysCall、服务商 synthesize、平台 POST）。新出现一个就失败，
 *   要在这里写明它怎么被门禁挡住；
 * - GATED：会扣费的入口路由，必须在处理函数里调 `windowOnly(c)`（多语言台用它的 `paid(c, …)`）；
 * - CARDED：会扣费的 AI 工具，处理函数里先过确认卡（花钱的先出卡，窗口里点了才做；配音确认卡）；
 * - EXEMPT：现在还没过门禁的入口，写明原因和谁来收。只许减少。
 */

export type SinkRole =
  | { role: "primitive"; note: string } // 扣费本身，门禁在上游入口
  | { role: "behind"; entries: string[]; note?: string } // 只能从这些入口（GATED 或 EXEMPT 的 key）走到
  | { role: "free"; note: string }; // 名字像，但不花钱

export const SINKS: Record<string, SinkRole> = {
  "src/server/generate/client.ts": { role: "primitive", note: "平台请求 call()、记花费 countSpend()；自带 Key 时转到 keysCall" },
  "src/server/voice.ts": { role: "primitive", note: "speak()：平台声音和复刻声音按字扣费，Mac 自带声音免费" },
  "src/server/voices/lines.ts": { role: "primitive", note: "配音中心逐句合成（provider.synthesize）" },
  "src/server/voices/platform.ts": { role: "primitive", note: "平台声音：合成前 countSpend，失败退回" },
  "src/server/generate/approve.ts": { role: "behind", entries: ["POST /api/generation/:pid/plans/:planId/approve", "POST /api/generation/:pid/groups/:group/reroll", "POST /api/canvas/:pid/generate"] },
  "src/server/generate/runner.ts": { role: "behind", entries: ["POST /api/generation/:pid/plans/:planId/approve", "POST /api/generation/:pid/takes/:takeId/retry"], note: "只跑已确认的生成，失败退回扣费" },
  "src/server/visuals/talking-platform.ts": { role: "behind", entries: ["POST /api/visuals/projects/:id/talking"] },
  "src/server/platform.ts": { role: "free", note: "POST /v1/*/estimate 只问价钱" },
  "src/server/index.ts": { role: "behind", entries: ["POST /api/voiceover/preview"] },
  "src/server/audio-gen.ts": { role: "behind", entries: ["tool create_voiceover"] },
  "private/workbenches/remix/backend/build.ts": { role: "behind", entries: ["remix 出片配音"] },
  "private/workbenches/remix/backend/voice.ts": { role: "behind", entries: ["remix 出片配音"] },
};

/** 入口 → 所在文件；测试检查处理函数里有 windowOnly / paid */
export const GATED: Record<string, string> = {
  "POST /api/generation/:pid/plans/:planId/approve": "src/server/generate/routes.ts",
  "POST /api/generation/:pid/takes/:takeId/retry": "src/server/generate/routes.ts",
  "POST /api/generation/:pid/groups/:group/reroll": "src/server/generate/routes.ts",
  "POST /api/canvas/:pid/generate": "src/server/canvas/routes.ts",
  "POST /api/visuals/projects/:id/talking": "src/server/visuals/routes.ts",
  "POST /api/voiceover/preview": "src/server/index.ts",
  "POST ${prefix}/preview": "src/server/voices/routes.ts",
  "POST ${prefix}/clone": "src/server/voices/routes.ts",
  "POST ${P}/batches/:id/sample": "private/workbenches/localize/server.ts",
  "POST ${P}/batches/:id/export": "private/workbenches/localize/server.ts",
  "POST ${P}/tasks/:id/retry": "private/workbenches/localize/server.ts",
  "POST ${P}/watches": "private/workbenches/localize/server.ts",
};

/** 工具 → 所在文件和它先过的确认卡；测试检查工具的处理函数里有这一步 */
export const CARDED: Record<string, { file: string; gate: string }> = {
  // 花钱的声音出配音确认卡（src/server/generate/voice-card.ts）；免费声音、读过的句子、窗口里的点击直接读
  "tool create_voiceover": { file: "src/server/audio-gen.ts", gate: "readOrCard(" },
};

/** 还没过窗口门禁的扣费入口。只许减少 */
export const EXEMPT: Record<string, { why: string; until: string }> = {
  "remix 出片配音": { why: "混剪台批量出片时逐条配音，只受每日上限", until: "混剪台的会话接配音确认卡（同一张卡，src/server/generate/voice-card.ts）" },
};
