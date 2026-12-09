import { z } from "zod";
import { clockOf, findingOf, quote, type Finding, type FindingKind, type Hit } from "./model.ts";

/**
 * 同一种错只犯一次: every kind of mistake that has happened becomes a rule with its source, and a check that fails
 * when it happens again. Built-in rules each have a check in this folder and an example that fails it
 * (tests/checkup-ledger.test.ts keeps them honest). Rules added later (by the user, or by the AI from the user's
 * words) can forbid text on screen, which is checked; a rule nothing can measure is shown to the AI as a checklist
 * item when it looks over its own work.
 */

export interface LedgerRule {
  id: string;
  /** the check that fails when the mistake happens again */
  kind: FindingKind;
  rule: string;
  /** where the rule comes from: who said it, when, or which commit added the check */
  source: string;
  /** what the check measures */
  check: string;
}

const DIRECTION = "「共同的质量规矩」（2026-11-10 定的检查方法）";
const CHECKUP_V1 = "出片体检第一版（590e09e、c878d40，2026-11-06/07）";
const SECOND_ROUND = "storyboard-direction.md「第二轮」";

export const BUILT_IN_RULES: readonly LedgerRule[] = [
  { id: "R-01", kind: "first-frame", rule: "第一帧不能黑、不能在淡入", source: `${DIRECTION}：第一帧就是封面`, check: "第一段画面晚于 0 秒开始或带淡入；成片第一帧亮度低于 6%，或比半秒后暗很多" },
  { id: "R-02", kind: "first-text", rule: "第一帧要有字，静音也看得懂在讲什么", source: `${DIRECTION}：第一帧就是封面（静音、手机大小）`, check: "第一帧的字幕、标题、图形里量不到，画面像素里（有成片用成片第一帧）也找不到手机上看得清的字（字高 ≥ 画宽 3%）" },
  { id: "R-03", kind: "name", rule: "人名、职位、产品名、数字照品牌事实一字不差", source: `${DIRECTION}：事实不许编`, check: "屏幕上的字出现品牌事实里的错误写法，或同一个名字换了空格、大小写" },
  { id: "R-04", kind: "color", rule: "品牌色只用准确色值", source: `${DIRECTION}：事实不许编；能量的就量（颜色）`, check: "用到的颜色离品牌色色差 1.5–10；成片里品牌色只出现偏了的版本；字幕颜色和目标差 8 以上" },
  { id: "R-05", kind: "sync", rule: "音效和动效落在对应的字上", source: `${DIRECTION}：能量的就量（卡点）`, check: "音效真正响起、图形或标题出现的时刻，离最近的字 80–350 毫秒" },
  { id: "R-06", kind: "av-length", rule: "声音和画面一样长", source: `${DIRECTION}：能量的就量（音画长度）`, check: "成片里声音和画面的长度差超过 0.1 秒" },
  { id: "R-07", kind: "clipping", rule: "声音不削波", source: `${DIRECTION}：能量的就量（响度）`, check: "成片声音顶到最大值 3 次以上，或真峰值高于 +0.5 dBTP" },
  { id: "R-08", kind: "hole", rule: "不许有没有画面的黑段", source: CHECKUP_V1, check: "时间线上 1 秒以上没有画面" },
  { id: "R-09", kind: "outside", rule: "字不出画、不被切", source: CHECKUP_V1, check: "量出来的文字框超出画面或被自己的框切掉" },
  { id: "R-10", kind: "platform", rule: "竖屏的字不进平台按钮区", source: `${CHECKUP_V1}；放的时候就按规范放`, check: "文字框落进 core/safe-area.ts 的平台区域" },
  { id: "R-11", kind: "face", rule: "字不盖脸", source: CHECKUP_V1, check: "文字框和人脸框重叠" },
  { id: "R-12", kind: "past-end", rule: "片段不超出素材", source: CHECKUP_V1, check: "片段入点加长度超过素材本身" },
  { id: "R-13", kind: "reading", rule: "字幕停留够读完", source: `${SECOND_ROUND}：读得完`, check: "边听边看的字快于每秒 9 字（实测口播 95% 在这以内）" },
  { id: "R-14", kind: "reading-text", rule: "画面上的字停留够读完", source: `${SECOND_ROUND}：读得完（每秒约 4–5 个字）`, check: "没人念的标题和图形里看得清的字快于每秒 4.5 字" },
  { id: "R-15", kind: "idle", rule: "不空转", source: `${SECOND_ROUND}：超过 3 秒画面和声音都没有变化算空转`, check: "画面不动（成片实测，或时间线上只有静图）且没有说话和音效，超过 3 秒" },
  { id: "R-16", kind: "bed", rule: "讲解片有一条从头到尾的背景音乐", source: "storyboard-direction.md「第三轮」（最大的问题是没有背景音乐）", check: "讲解片没有配乐、配乐断开 1 秒以上，或成片 10% 以上的时间低于 −50 dBFS（参考片 0.4–6.7%）" },
  { id: "R-17", kind: "seam", rule: "剪在连读处的要人听一下", source: "docs/requests/checkup-speech-seams.md（剪点安全：连读处没有能下刀的停顿）", check: "语音轨的硬接缝，一侧在说话中间（core/cut-points.ts 的 tierAt：附近既没有静音也没有字间低谷）" },
];

/** A rule added later, kept in the app's data (src/server/checkup/ledger.ts). */
export const AddedRule = z.object({
  id: z.string(),
  rule: z.string().min(2).max(120),
  /** the user's words, or the finding it came from */
  source: z.string().min(2).max(400),
  /** text that must not be on screen (checked) */
  avoid: z.array(z.string().min(1).max(60)).max(20).default([]),
  /** only for this project; unset = everywhere */
  projectId: z.string().optional(),
  addedAt: z.string(),
});
export type AddedRule = z.infer<typeof AddedRule>;

/** On-screen text that breaks an added rule: each rule is one finding (one cause). */
export function addedRuleFindings(rules: readonly AddedRule[], texts: ReadonlyArray<{ t: number; text: string }>): Finding[] {
  return rules.filter((r) => r.avoid.length).flatMap((r) => {
    const hits: Hit[] = [];
    for (const x of texts) {
      const bad = r.avoid.find((w) => x.text.includes(w));
      if (bad) hits.push({ t: x.t, note: `${clockOf(x.t)} ${quote(x.text)}里有「${bad}」` });
    }
    return findingOf("must", "rule", `又犯了记过的错：${r.rule}`, hits, { how: `照这条规则改（依据：${r.source.slice(0, 60)}）`, basis: "observed" });
  });
}

/** Added rules nothing can measure: the AI looks for them itself on the contact sheet. */
export const lookForRules = (rules: readonly AddedRule[]): string[] => rules.filter((r) => !r.avoid.length).map((r) => r.rule);
