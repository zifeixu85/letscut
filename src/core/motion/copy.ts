/**
 * 文案检查（讲解片的文案容易太有深意、没有悬念、没有钩子、AI 味太重）。
 * 量方向（名字、简介）和分镜（旁白、画面字）：
 * - 开头点题：第一镜旁白的第一句（或画面第一行字）是个问题；
 * - 镜尾钩子：除最后一镜，每镜旁白结尾给下一镜留个想知道的东西（问句、话没说完、「猜」「到底」「接下来」这类）；
 * - 禁用写法：「不是……而是……」、排比、成对引号强调、抽象大词、升华式结尾；
 * - 说人话：一句话（逗号之间）超过 LONG 个字的标出来；数一下几镜有具体的数字。
 * 只是规则量，查不出所有 AI 味，但同一种错能每次都量到。
 */

export type CopyKind = "no-question" | "no-hook" | "not-but" | "parallel" | "quotes" | "big-word" | "uplift" | "long" | "ellipsis" | "questions" | "crowded" | "long-name" | "spoiler" | "early-flip" | "textbook";
export interface CopyHit { where: string; kind: CopyKind; text: string }
export interface CopyReport {
  /** 开头第一句是问题 */
  opening: boolean;
  /** 除最后一镜，结尾留了钩子的镜数 */
  hooks: { open: number; total: number };
  /** 禁用写法命中几处 */
  banned: number;
  /** 旁白里有具体数字的镜数 */
  numbers: number;
  /** 给了概念名时：旁白或画面字里说没说出来（第四版的路子：中段说出概念名） */
  named?: boolean;
  hits: CopyHit[];
}
export interface CopyInput {
  /** 这条片讲的概念名（比如「幸存者偏差」）；给了就量说没说出来 */
  concept?: string;
  directions?: ReadonlyArray<{ name: string; oneLine: string }>;
  /** role 里有「反转」的那一镜是翻过来的地方：量它之前有没有漏答案 */
  shots: ReadonlyArray<{ narration: string; lines?: readonly string[]; role?: string }>;
}

/** 逗号之间超过这么多字算长句 */
export const LONG = 16;
/** 方向名最多几个字（一眼知道讲什么） */
export const MAX_NAME = 12;
/** 一句旁白塞了几件事：小句到这么多、或字数超过 CROWDED_CHARS，算一句里塞了好几件事 */
export const CROWDED_CLAUSES = 4;
export const CROWDED_CHARS = 26;
const BANNED: ReadonlySet<CopyKind> = new Set(["not-but", "parallel", "quotes", "big-word", "uplift", "ellipsis", "questions", "spoiler", "early-flip", "textbook"]);
/** 反转之前不许出现的、暗示答案的词（概念名另算） */
const HINTS = /没回来|只看到|只看见|看到的都是|没算进|漏掉|其实|答案是|真相/u;
/** 课本句：讲概念的来源、定义、争议（邓巴数第 3–5 镜连着三镜讲定义，观众会走） */
const TEXTBOOK = /最初来自|来源于|起源于|研究表明|研究发现|有争议|因人而异|指的是|被称为|理论认为|学者|定义/u;
const ELLIPSIS = /…+|\.{3,}/gu;
const ENDS_QUESTION = /[？?]\s*$/u;
/** 方向名前面 AI 自己加的「推荐｜」「大胆版｜」不算字数 */
const nameOf = (s: string) => s.replace(/^[^｜|]{1,4}[｜|]/u, "").replace(/[\s，。！？、；：,.!?;:]/gu, "");

const QUESTION = /[？?]|为什么|为何|怎么|多少|凭什么|是不是|[吗呢]/u;
const OPEN_END = /(?:[？?]|…+|—+|[：:])\s*$/u;
const PULL = /猜|到底|接下来|下一|(?:先|再|放大|钻进去|往里|接着|回头|仔细)看|看看|看它|往哪|换成|再试|放回|先别急|还没完|还有呢|等等|呢[？?。]?$|怎么回事|为什么|秘密在|答案在|问题来了|奇怪的是|没想到|就在这时|直到/u;
const NOT_BUT = [/不是[^。！？!?]{0,20}?而是/u, /与其[^。！？!?]{0,20}不如/u, /不(?:仅|只)[^。！？!?]{0,20}(?:更|还|而且)/u];
const QUOTES = /[“「『"][^”」』"]{1,30}[”」』"]/u;
const BIG_WORDS = /本质|底层逻辑|维度|赋能|升华|深意|意味着|象征|隐喻|永恒|宿命|命运|灵魂|诗意|回响|余韵|低语|悖论|真谛|奥秘|智慧|见证|旅程|温柔|治愈|静默|共鸣|叩问|浪漫|哲思|宇宙的|生命的|时间的|世界的|一场关于|某种/u;
const UPLIFT = /这就是|这正是|这便是|告诉我们|提醒我们|才是真正|真正的|也许|或许|终将|永远|每一个/u;
const NUMBER = /\d|百分之|[一二两三四五六七八九十百千万]+\s*(?:个|倍|度|克|斤|人|年|次|成|天|秒|分钟|小时|米|厘米|公里|岁)/u;

const sentences = (s: string) => s.split(/(?<=[。！？!?])/u).map((x) => x.trim()).filter(Boolean);
const clauses = (s: string) => s.split(/[，,；;。！？!?、：:\s]+/u).map((x) => x.trim()).filter(Boolean);

/** 三句以上连着用同样的两个字开头 */
function parallel(s: string): boolean {
  const c = clauses(s).filter((x) => [...x].length >= 2);
  for (let i = 0; i + 2 < c.length; i++) {
    const head = c[i]!.slice(0, 2);
    if (c[i + 1]!.startsWith(head) && c[i + 2]!.startsWith(head)) return true;
  }
  return false;
}

/** 结尾给下一镜留了想知道的东西 */
export function leavesHook(narration: string): boolean {
  const t = narration.trim();
  const last = sentences(t).at(-1) ?? t;
  return OPEN_END.test(t) || PULL.test(last);
}

function banned(where: string, text: string, o: { last?: boolean } = {}): CopyHit[] {
  const out: CopyHit[] = [];
  if (NOT_BUT.some((r) => r.test(text))) out.push({ where, kind: "not-but", text });
  if (parallel(text)) out.push({ where, kind: "parallel", text });
  if (QUOTES.test(text)) out.push({ where, kind: "quotes", text });
  if (BIG_WORDS.test(text)) out.push({ where, kind: "big-word", text: text.match(BIG_WORDS)![0] });
  if (o.last && UPLIFT.test(text)) out.push({ where, kind: "uplift", text });
  return out;
}

export function copyCheck(x: CopyInput): CopyReport {
  const hits: CopyHit[] = [];
  (x.directions ?? []).forEach((d, k) => {
    hits.push(...banned(`方向 ${k + 1} 名字`, d.name), ...banned(`方向 ${k + 1} 简介`, d.oneLine));
    if ([...nameOf(d.name)].length > MAX_NAME) hits.push({ where: `方向 ${k + 1} 名字`, kind: "long-name", text: d.name });
  });
  const first = x.shots[0];
  const opening = Boolean(first) && (QUESTION.test(sentences(first!.narration)[0] ?? "") || QUESTION.test(first!.lines?.[0] ?? ""));
  if (first && !opening) hits.push({ where: "第 1 镜旁白", kind: "no-question", text: first.narration });
  let open = 0;
  x.shots.forEach((s, i) => {
    const where = `第 ${i + 1} 镜旁白`;
    const last = i === x.shots.length - 1;
    if (!last) {
      if (leavesHook(s.narration)) open += 1;
      else hits.push({ where, kind: "no-hook", text: s.narration });
    }
    hits.push(...banned(where, s.narration, { last }));
    for (const l of s.lines ?? []) hits.push(...banned(`第 ${i + 1} 镜画面字`, l));
    const parts = clauses(s.narration);
    const long = parts.find((c) => [...c].length > LONG);
    if (long) hits.push({ where, kind: "long", text: long });
    if (parts.length >= CROWDED_CLAUSES || [...parts.join("")].length > CROWDED_CHARS) hits.push({ where, kind: "crowded", text: s.narration });
  });
  // 全片：省略号最多一次；用问句收尾的镜头不超过一半
  const dots = x.shots.reduce((a, s) => a + (s.narration.match(ELLIPSIS)?.length ?? 0), 0);
  if (dots > 1) hits.push({ where: "全片旁白", kind: "ellipsis", text: `${dots} 处省略号` });
  const asks = x.shots.filter((s) => ENDS_QUESTION.test(s.narration.trim())).length;
  if (asks * 2 > x.shots.length) hits.push({ where: "全片旁白", kind: "questions", text: `${asks}/${x.shots.length} 镜用问句收尾` });
  const concept = x.concept?.trim();
  // 用反转开头：翻过来之前不许漏答案；第 1 镜抛问题后，至少一镜让观众把错的判断当真，才翻
  const flip = x.shots.findIndex((s) => (s.role ?? "").includes("反转"));
  if (flip >= 0) {
    if (flip < 2) hits.push({ where: `第 ${flip + 1} 镜旁白`, kind: "early-flip", text: x.shots[flip]!.narration });
    x.shots.slice(0, flip).forEach((s, i) => {
      const said = [s.narration, ...(s.lines ?? [])].join("｜");
      const leak = (concept && said.includes(concept) ? concept : "") || said.match(HINTS)?.[0];
      if (leak) hits.push({ where: `第 ${i + 1} 镜旁白`, kind: "spoiler", text: leak });
    });
  }
  // 概念的来源、定义、争议最多一镜
  x.shots.map((s, i) => [s, i] as const).filter(([s]) => TEXTBOOK.test(s.narration)).slice(1)
    .forEach(([s, i]) => hits.push({ where: `第 ${i + 1} 镜旁白`, kind: "textbook", text: s.narration.match(TEXTBOOK)![0] }));
  return {
    opening,
    hooks: { open, total: Math.max(0, x.shots.length - 1) },
    banned: hits.filter((h) => BANNED.has(h.kind)).length,
    numbers: x.shots.filter((s) => NUMBER.test(s.narration)).length,
    ...(concept ? { named: x.shots.some((s) => s.narration.includes(concept) || (s.lines ?? []).some((l) => l.includes(concept))) } : {}),
    hits,
  };
}

/** 考题表里的一格 */
export function copyLine(r: CopyReport): string {
  return `${r.opening ? "开头是问句" : "开头不是问句"}，${r.hooks.open}/${r.hooks.total} 镜留钩子，禁用写法 ${r.banned} 处`;
}

export const COPY_KIND: Record<CopyKind, string> = {
  "no-question": "开头不是问题",
  "no-hook": "结尾没留钩子",
  "not-but": "不是……而是",
  parallel: "排比",
  quotes: "引号强调",
  "big-word": "抽象大词",
  uplift: "升华式结尾",
  long: "句子太长",
  ellipsis: "省略号太多",
  questions: "问句收尾太多",
  crowded: "一句里塞了好几件事",
  "long-name": "方向名太长",
  spoiler: "反转前漏了答案",
  "early-flip": "翻得太早",
  textbook: "课本句超过一镜",
};
