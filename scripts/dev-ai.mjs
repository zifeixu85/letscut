#!/usr/bin/env node
// 开发数据目录用假 AI 还是真 AI（src/server/dev-ai.ts、docs/workbenches.md「开发时默认用假 AI」）。
//
// 用法：node scripts/dev-ai.mjs <fake|real|status> <数据目录> [ai|paid]
//   node scripts/dev-ai.mjs status .aicut-dev/home-sb        看现在是哪种（AI、花钱的配音和生成各一项）
//   node scripts/dev-ai.mjs real   .aicut-dev/home-sb        全部打开：真 AI + 真的配音和生成（会花额度、会扣钱）
//   node scripts/dev-ai.mjs fake   .aicut-dev/home-sb        全部切回（默认就是这样）
//   node scripts/dev-ai.mjs real   .aicut-dev/home-sb ai     只打开真 AI
//   node scripts/dev-ai.mjs real   .aicut-dev/home-sb paid   只打开花钱的配音和生成（会真的花钱：先估好花费，做完切回）
//   node scripts/dev-ai.mjs fake   .aicut-dev/home-sb paid   只切回花钱那一项
//
// 只认 .aicut-dev/ 下的目录：安装版的数据目录永远用真实 AI，这个脚本也不碰它。
// 切换马上生效，不用重启后端。dev-ai.json 里 paid 没写时跟 mode 走（src/server/dev-ai.ts）。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [mode, dir, scope = "all"] = process.argv.slice(2);
const FILE = "dev-ai.json";
const usage = "用法：node scripts/dev-ai.mjs <fake|real|status> <数据目录> [ai|paid]，比如 node scripts/dev-ai.mjs real .aicut-dev/home-sb";

if (!["fake", "real", "status"].includes(mode) || !dir || !["all", "ai", "paid"].includes(scope)) {
  console.error(usage);
  process.exit(2);
}
const root = resolve(dir);
if (!root.split(/[\\/]/).includes(".aicut-dev")) {
  console.error(`只能切 .aicut-dev/ 下的开发数据目录，这个不是：${root}`);
  process.exit(2);
}
const file = join(root, FILE);
const read = () => {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; }
};
const now = read();
const ai = now.mode === "real" ? "real" : "fake";
const paid = (now.paid ?? now.mode) === "real" ? "real" : "fake";
const red = "\x1b[41m\x1b[97m";
const off = "\x1b[0m";
const say = (a, p) => `${root}：${a === "real" ? "真 AI（会花额度）" : "假 AI"}；花钱的配音和生成：${p === "real" ? "真的（会扣钱）" : "替身 / 不做"}`;

if (mode === "status") {
  console.log(say(ai, paid));
} else {
  const next = {
    mode: scope === "paid" ? ai : mode,
    paid: scope === "ai" ? paid : mode,
  };
  if (next.mode === "fake" && next.paid === "fake") rmSync(file, { force: true });
  else {
    mkdirSync(root, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...now, ...next, at: new Date().toISOString() }, null, 1)}\n`);
  }
  if (mode === "real" && scope !== "paid") {
    console.log(`\n${red} ⚠ 真 AI 已打开 ${off} ${root}`);
    console.log(`${red}   ${off} 这个目录里的 AI 调用（对话、分镜、代码动画、各工作台）现在都调真模型，花 Codex / Claude 的额度和流量。`);
    console.log(`${red}   ${off} 只跑少量镜头看效果；同样的调用会用开发缓存（${join(root, "ai-cache")}）。`);
  }
  if (mode === "real" && scope !== "ai") {
    console.log(`\n${red} ⚠ 花钱的配音和生成已打开 ${off} ${root}`);
    console.log(`${red}   ${off} 配音会用真声音读（我的声音、平台声音按字扣钱），生成、复刻会真扣平台积分或你自己的 Key。`);
    console.log(`${red}   ${off} 会真的花钱，先估好花费。做完切回：node scripts/dev-ai.mjs fake ${dir} paid`);
  }
  if (mode === "real") console.log(`${red}   ${off} 全部切回：node scripts/dev-ai.mjs fake ${dir}\n`);
  else console.log(scope === "all" ? `${root}：已切回假 AI，花钱的配音和生成用替身（不调真模型、不花钱）` : say(next.mode, next.paid));
}
