/**
 * 第三轮验收样片：声音先行、画面转换不叠加、要有质感。两个新题目（不照搬参考片的内容），各 40–90 秒，
 * 每支两个版本：「只有音乐 + 画面字」「音乐 + 配音」。音乐和音效都本机合成或用内置的，配音用系统声音，不花钱。
 *
 *   AICUT_HOME=$PWD/.aicut-dev/home-motion npx tsx src/server/motion/film3-sample.ts [题号…]
 */
import { makeVibeFilm, previewStyles } from "./film3.ts";

// 参考片里已有的世界和题材不要用
const AVOID = "信息论、星空和金色光线、Windows 98 对话框、旧电脑、音效素材库、产品发布会界面、蝴蝶效应、单摆和双摆、中国古建筑屋顶和斗拱、剪映节点画布";
const TOPICS: Array<{ topic: string; direction?: number; redo?: number[]; structure?: "two-act"; styles?: boolean }> = [
  // 两幕式反差 + 音效随动作 + 开头三种风格并排
  { topic: "冰为什么浮在水上：大多数东西冻住了会沉下去，水偏偏不", structure: "two-act", styles: true },
  { topic: "邓巴数：为什么你真正维持得住的关系，大约只有 150 个" },
];

// 用法：film3-sample.ts [题号…] [--redo 1,3] [--no-styles]
const args = process.argv.slice(2);
const redoArg = args.indexOf("--redo") >= 0 ? args[args.indexOf("--redo") + 1]!.split(",").map(Number) : undefined;
const noStyles = args.includes("--no-styles");
const pick = args.filter((a, k) => /^\d+$/.test(a) && args[k - 1] !== "--redo").map(Number).filter((n) => n >= 0 && n < TOPICS.length);
const which = pick.length ? pick : TOPICS.map((_, i) => i);
const results = await Promise.all(which.map(async (i) => {
  const t = TOPICS[i]!;
  const o = { seconds: 60, direction: t.direction, redo: redoArg ?? t.redo, structure: t.structure, avoid: AVOID, concurrency: 3, onLog: (l: string) => process.stdout.write(`[${i}] ${l}\n`) };
  const film = await makeVibeFilm(t.topic, o);
  const styles = t.styles && !noStyles ? await previewStyles(t.topic, o) : [];
  return { film, styles };
}));
for (const { film: r, styles } of results) {
  process.stdout.write(`\n${r.topic}\n  ${r.textVersion}\n  ${r.voiceVersion}\n  ${r.seconds.toFixed(1)} 秒，方向「${r.direction.name}」，音效每分钟 ${r.sound.sfxPerMinute} 个\n  ${JSON.stringify(r.sound.text.findings)} ${JSON.stringify(r.sound.voice.findings)}\n`);
  for (const s of styles) process.stdout.write(`  风格「${s.name}」 ${s.video}\n`);
}
