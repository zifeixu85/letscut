import { z } from "zod";
import { runStructured } from "../structured.ts";

/**
 * 讲解片的文案和画面规矩（第四版路子）。
 * 要防的是文案太有深意、没有悬念、没有钩子、AI 味太重；要的是从实际的案例入手，
 * 引申到延伸理论，讲清能运用在哪些地方，保持一些科幻色彩和炫酷的动效。出方向和写分镜都用这两段，写完再「念一遍」。
 */

export const COPY_RULES = `文案规矩（最要紧）：
- 开头：这个题目有反直觉的点，就用一个真实的案例开头，先让观众跟着下一个错的判断（问他会怎么选），再翻过来；没有反直觉的点，就用一个观众见过的具体现象开头，留一个他想知道答案的问题。按题目选，别把所有片子都套成同一个模子。
- 用反转开头时（硬规矩）：翻过来之前的镜头里，不许出现答案，也不许出现暗示答案的词（概念名、「没回来」「只看到」「其实」这类）；第 1 镜抛出问题后，至少有一镜让观众把那个错的判断当真（顺着它往下讲，像是对的），下一镜才翻过来。翻过来的那一镜，role 写「反转」。
- 中段说出概念的名字和原因，再给两三个观众身边的例子，每个一镜，带具体的数或具体的东西。
- 概念的名字和来源最多占一镜，要用一个具体的东西带出来（比如「你记得住近况的人，数一数，一般到不了一百五」），不要讲成课本句（「它最初来自……的研究」）；争议一句带过，或者不讲。
- 结尾给一个能带走的用法（下次遇到这种事，先做什么、先问什么），不讲道理、不升华。
- 悬念靠「先让观众判断错再翻过来」或「话说一半，下一镜接上」，不是每镜末尾加一个问句；用问句收尾的镜头不超过一半。
- 说人话：短句、口语，可以用「你」，不用书面语。每镜旁白是一两句完整的话，一句只说一件事；不要把一句话拆在两镜之间；省略号全片最多一次。
- 真实案例只用确定的事实，人名、年份、数字拿不准就不写。
- 不要这些写法：抽象的大词（本质、意义、智慧、见证、旅程、维度、温柔、回响……）、拿比喻当标题、排比、「不是……而是……」、成对的引号强调、升华式的结尾（「这就是……」「告诉我们……」「真正的……」）。`;

export const PICTURE_RULES = `画面规矩（画面用代码动画画，只写它画得稳的东西，但在这个范围里尽量具体，别退到抽象的卡片）：
- 做得稳：几何体加字就能做出来的真东西（飞机、弹孔、装甲板、店面、排行榜、净值曲线、书封、量杯、冰块……）；大字和数字当画面（数字跳动、两个数对比）；图表和示意；一个主角物体旋转、翻面、落下、浮起、变形；镜头推近、拉远、平移、跟着主角走；简单的物理（落下、弹起、浮沉、碰撞）；光影做出金属、黏土、玻璃的质感。
- 不稳，不要写：写实场景和照片感（真实的展厅、仓库、街道、风景）；人和人形（人物、表情、手、人群、剪影）；大空间纵深（望不到头、延伸到地平线、宇宙、星系）；全息、体积光、漂浮的尘埃和粒子；镜头穿过小孔、门缝、闸机，一镜里连换几个空间；很多东西同时各自动；满屏小字的界面和报表。
- 科幻色彩和炫的动效只放两镜：开头，和反转那一镜（没有反转就放落点）。别的镜头稳稳地讲清楚。每镜的画面说明最多两句。`;

/** 念着不顺的几类（要能抓出意思绕、书面语、两句接不上） */
export const STIFF = ["意思绕", "书面语", "两句接不上", "一句塞两件事", "搭配不对", "拆在两镜之间"] as const;
const Problem = z.enum(["", ...STIFF]).describe(`不顺的话是哪一类：${STIFF.join(" / ")}；顺就空字符串`);

const Judged = z.object({
  shots: z.array(z.object({
    index: z.number().describe("第几镜，从 1 数"),
    smooth: z.boolean().describe("当口播念一遍，顺不顺"),
    problem: Problem,
    why: z.string().describe("不顺的话：念着哪里别扭（具体到哪几个字）；顺就空字符串"),
    narration: z.string().describe("不顺的：重写成顺口的一两句；顺的：原样"),
    lines: z.array(z.string()).max(2).describe("画面上的字：只放旁白里正在说的关键词或数字，每行 8 个字以内"),
  })),
});
const Rejudged = z.object({ shots: z.array(z.object({ index: z.number(), smooth: z.boolean(), problem: Problem, why: z.string() })) });

/** 「念一遍」改掉的一句 */
export interface PolishChange { index: number; before: string; after: string; problem: string; why: string }
/** 改过还不顺、留了原句的一句（对照稿、分镜卡上标出来） */
export interface PolishStiff { index: number; narration: string; problem: string; why: string }
export interface PolishReport { changes: PolishChange[]; stiff: PolishStiff[]; /** 念一遍用了多久（毫秒） */ ms?: number; /** 念一遍失败了（留了原句）：为什么 */ error?: string }

const JUDGE = `把每一句当口播念一遍，判「顺 / 不顺」，说出理由。这几类都算不顺：
- 意思绕：念一遍听不懂，或者要回头想一下才明白（比如「发动机没弹孔，不代表挨打也能回来」）；
- 书面语：像课本、论文、新闻稿（比如「它最初来自灵长类大脑与群体大小的研究」）；
- 两句接不上：前后两句之间少了一步（比如「创业自传里有人押上积蓄。创业失败的人未必出书。」）；
- 一句塞两件事，或者三件事挤在一句里（比如「重量没变，体积变大，密度变小」）；
- 搭配不对：词和词配不上（比如「稳定关系大约能维持一百五十个」）；
- 拆在两镜之间：一句话前半在这一镜、后半在下一镜。`;

/**
 * 念一遍：每句旁白当口播念，判「顺 / 不顺」并说理由，不顺的必须改；改完的再判一次，
 * 还不顺就留原句、标出来（不来回改）。意思不变、不加新事实；画面字跟着旁白对上。AI 回来的对不上镜号、空的，留原句。
 */
export async function polishNarration<S extends { narration: string; lines: string[] }>(topic: string, shots: S[], o: { usage?: { projectDir: string; label: string }; signal?: AbortSignal } = {}): Promise<{ shots: S[] } & PolishReport> {
  const a = await runStructured(`下面是一条讲解短视频（题目：${topic}）每一镜的旁白，会读出来，也会变成字幕。
${JUDGE}

不顺的必须重写成顺口的一两句：意思不变，不加新的事实和数字，每镜 12–22 个字；顺的原样返回，不要为改而改。
画面上的字（lines）只放旁白里正在说的关键词或数字：旁白改了，lines 跟着对上（每行 8 个字以内，最多 2 行）。

${shots.map((s, i) => `${i + 1}. 旁白：${s.narration}｜画面字：${s.lines.join(" / ") || "（无）"}`).join("\n")}

只回答 JSON：{ "shots": [{ "index", "smooth", "problem", "why", "narration", "lines" }] }，每一镜都要有。`, Judged, { signal: o.signal, usage: o.usage, effort: "low" });
  const rewritten = new Map<number, { narration: string; lines: string[]; problem: string; why: string }>();
  for (const p of a.shots) {
    const i = Math.round(p.index) - 1;
    const after = p.narration.trim();
    if (p.smooth || !shots[i] || !after || after === shots[i]!.narration.trim()) continue;
    rewritten.set(i, { narration: after, lines: p.lines.map((l) => l.trim()).filter(Boolean).slice(0, 2), problem: p.problem, why: p.why.trim() });
  }
  // 改完的再判一次：还不顺就留原句、标出来
  const again = new Map<number, { smooth: boolean; problem: string; why: string }>();
  if (rewritten.size) {
    try {
      const b = await runStructured(`下面是一条讲解短视频（题目：${topic}）里改过的几句旁白。
${JUDGE}

只判，不改：
${[...rewritten].map(([i, r]) => `${i + 1}. ${r.narration}`).join("\n")}

只回答 JSON：{ "shots": [{ "index", "smooth", "problem", "why" }] }。`, Rejudged, { signal: o.signal, usage: o.usage, effort: "low" });
      for (const p of b.shots) again.set(Math.round(p.index) - 1, { smooth: p.smooth, problem: p.problem, why: p.why.trim() });
    } catch (e) {
      if (o.signal?.aborted) throw e;
    }
  }
  const changes: PolishChange[] = [];
  const stiff: PolishStiff[] = [];
  const out = shots.map((s, i) => {
    const r = rewritten.get(i);
    if (!r) return s;
    const j = again.get(i);
    if (j && !j.smooth) {
      stiff.push({ index: i + 1, narration: s.narration, problem: r.problem || j.problem, why: r.why || j.why });
      return s;
    }
    changes.push({ index: i + 1, before: s.narration, after: r.narration, problem: r.problem, why: r.why });
    return { ...s, narration: r.narration, lines: r.lines.length ? r.lines : s.lines };
  });
  return { shots: out, changes, stiff };
}
