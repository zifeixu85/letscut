/**
 * 第二轮验收样片：不用模板，两个题目（一个物理、一个哲学），各 30–60 秒，本机系统声音配音（不花钱）。
 *
 *   AICUT_HOME=$PWD/.aicut-dev/home-motion npx tsx src/server/motion/film-sample.ts [题号…]
 */
import { makeFilm } from "./film.ts";

// 两个题目各用一个方向（下标从 0 起），让两条片子的风格明显不同：物理用冷白精密机床，哲学用黑箱剧场
// redo：要重新写的镜头（从 1 数）；其余做好的直接用，字幕等页面外的东西变了只重渲
const TOPICS: Array<{ topic: string; direction: number; redo?: number[] }> = [
  { topic: "量子隧穿：电子为什么能穿过一堵它明明翻不过去的墙", direction: 0, redo: [4] },
  { topic: "忒修斯之船：一艘船的木板全换过一遍，它还是原来那艘船吗", direction: 2 },
];

const pick = process.argv.slice(2).map(Number).filter((n) => n >= 0 && n < TOPICS.length);
const which = pick.length ? pick : TOPICS.map((_, i) => i);
const results = await Promise.all(which.map((i) => makeFilm(TOPICS[i]!.topic, { seconds: 45, direction: TOPICS[i]!.direction, redo: TOPICS[i]!.redo, concurrency: 3, onLog: (l) => process.stdout.write(`[${i}] ${l}\n`) })));
for (const r of results) process.stdout.write(`\n${r.topic}\n  ${r.video}（${r.seconds.toFixed(1)} 秒，方向「${r.directions[r.chosen]!.name}」）\n`);
