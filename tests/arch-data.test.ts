import { PRODUCT } from "../src/core/product.ts";
import { describe, expect, it } from "vitest";
import { ratchet, reportFixed } from "./arch-lib.ts";
import { SILENT_CATCHES } from "./arch-baseline.ts";
import { dataRootSegments, silentCatches } from "./arch-rules.ts";

/**
 * 数据目录（开发时是 AICUT_HOME）里只许出现下面这些。新加一个目录或文件：先在这里写明它放什么、
 * 谁清理，再改 AGENTS.md。`*` 结尾的是按前缀起名的。
 */
export const DATA_DIRS: Record<string, string> = {
  projects: "项目（project.json、history.json、usage.jsonl、每个项目自己的派生文件）",
  cache: "可以重建的派生文件：缩略图、波形、转写、配音试听、渲染中间件（目前没人清理）",
  exports: "成片的渲染目录；交付到用户选的导出位置由 delivery.ts 复制",
  packs: "增强包（模型、字体）下载",
  graphics: "动态图形 HTML 和它的帧缓存（graphics-retire.ts 按项目引用清理）",
  motion: "代码动画的成片、配音、评测记录",
  generated: "平台生成下载回来的图片、视频、音乐",
  secrets: "平台密钥（加密存放）",
  keys: "自带 Key 的任务记录",
  voices: "配音中心：我的录音、复刻声音",
  audio: "AI 配音生成的音频",
  anchors: "「我的资产」：跨项目的人物、场景、物品、风格",
  brand: "全局品牌事实",
  checkup: "错题本（全局）",
  skills: "Skill 库",
  workbenches: "各工作台自己的数据（workbenchDir）",
  tasks: "存盘的后台任务，一个 topic 一个文件（src/server/base/tasks；每个 topic 只留最近 100 个）",
  run: "每个在跑的服务端起了哪些进程（processes-<服务端 pid>.json）：正常退出时自己删；崩了的，下次启动核对后结束它留下的进程再删（src/server/base/leftovers.ts，步骤 D）",
  logs: "服务端日志 server.log（src/server/base/log.ts）：一个满 5 MB 换下一个，只留 3 个，自己轮换，不用清理",
  "ai-cache": "开发时真 AI 的结构化调用缓存（只在 .aicut-dev 下写）",
  "多语言成片": "多语言台的成片交付目录（storage.ts 统计它的占用）",
  [`${PRODUCT.storage.dataDir}-清理-*`]: "存储清理时先挪进这里，确认后再删（storage.ts）",
  "settings.json": "设置",
  "visuals.json": "画面能力的设置（素材库地址等）",
  "online-sounds.json": "在线音效的开关和来源",
  "agent-models.json": "本机 AI 的模型列表缓存",
};

describe("数据目录白名单", () => {
  it("join(DATA_ROOT, …) 的第一段都在白名单里", () => {
    const bad = dataRootSegments().filter((s) => !(s.segment in DATA_DIRS)).map((s) => `${s.segment}（${s.at}）`);
    expect(bad, "新的数据目录先登记在 tests/arch-data.test.ts 的 DATA_DIRS，写明放什么、谁清理").toEqual([]);
  });

  it("扫描找得到数据目录（防止扫描失灵后测试空过）", () => {
    const used = new Set(dataRootSegments().map((s) => s.segment));
    reportFixed("数据目录白名单里已经不用的项", Object.keys(DATA_DIRS).filter((k) => !used.has(k)));
    expect(used.has("projects") && used.has("cache") && used.has("exports")).toBe(true);
  });
});

describe("吞错", () => {
  it("新写的 .catch(() => {}) 和空 catch {} 带一句注释说明为什么可以不管（现有的在基线里）", () => {
    const now: Record<string, number> = {};
    for (const at of silentCatches()) { const f = at.slice(0, at.indexOf(":")); now[f] = (now[f] ?? 0) + 1; }
    const { over, fixed } = ratchet(now, SILENT_CATCHES);
    reportFixed("没写原因的吞错", fixed);
    const where = (f: string) => silentCatches().filter((x) => x.startsWith(`${f.split(":")[0]}:`)).join("、");
    expect(over.map((o) => `${o} → ${where(o)}`), "在同一行、上一行或块里写一句为什么可以不管；或者把错误往上抛 / 打出来").toEqual([]);
  });
});
