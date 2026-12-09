import { z } from "zod";
import {
  RATIO_SIZE, directionFrom, editShot, isLanding, isTurn, keepMade, newId, round1, shotFromVibe, targetSeconds, vibeOf, withChat,
  type Ratio, type RedoItem, type Shot, type Storyboard,
} from "../../core/storyboard/model.ts";
import { proposeVibeDirections, VibeShot, writeVibeScript, type VibeDirection, type VibeShot as VibeShotT } from "../../server/motion/film-ai.ts";
import { writeVibeOutline, writeVibePart } from "../../server/motion/film-parts.ts";
import { Part, isLong, isLongBrief, longSeconds, outlineSeconds, outlineText, partOfShot, wantsParts } from "../../core/storyboard/parts.ts";
import { SaidAnswer, ledgerPrompt, saidFrom, withSaid, type Said } from "../../core/storyboard/ledger.ts";
import type { Services } from "../../server/services.ts";
import { runStructured } from "../../server/structured.ts";

/**
 * 三步里的「方向」和「分镜」。规则只留一份：方向和分镜都交给代码动画会话的
 * proposeVibeDirections / writeVibeScript（声音先行、一个贯穿的主角、开头 3 秒点题、情绪曲线、反差和落点），分镜台只负责
 * 存下来、让用户挑、用一句话改。都只花 token（runStructured，记进项目账本）。
 */

export const usage = (services: Services, projectId: string, label: string) => ({ projectDir: services.store.projectDir(projectId), label: `分镜：${label}` });

/** 用户自己的要求（开头那句话里的、后来对话里说过的）：交给 AI 当优先要求 */
export const userBrief = (b: Pick<Storyboard, "asks">): string | undefined => (b.asks.length ? b.asks.join("\n") : undefined);

/** 方向名前面 AI 自己加的标签（推荐、大胆版、两幕反差……）去掉 */
export const cleanName = (name: string): string => {
  const parts = name.split(/[｜|:：]/).map((x) => x.trim()).filter(Boolean);
  return (parts.length > 1 && parts[0]!.length <= 6 ? parts.slice(1).join("") : name.trim()).slice(0, 60) || name.slice(0, 60);
};

/** 方向的画幅 → 项目画布（3:4 当竖屏） */
export const ratioOf = (aspect: string): Ratio => (aspect === "16:9" ? "16:9" : aspect === "1:1" ? "1:1" : "9:16");

/** 项目画布的宽高 → 画幅 */
export const ratioOfSize = (width: number, height: number): Ratio => (width > height ? "16:9" : height > width ? "9:16" : "1:1");

/**
 * 用户自己定的画幅（不然选了横屏，三个方向会各出各的）。只有首页选了「自动」（项目画布跟素材走）
 * 又还没有素材时算没定，交给方向自己选；自动但带了素材的，画幅跟着素材，也算定了。
 */
export async function fixedRatio(services: Services, projectId: string): Promise<Ratio | undefined> {
  const [p, meta] = await Promise.all([services.store.get(projectId), services.meta(projectId)]);
  const footage = p.assets.some((a) => a.role === "footage" && (a.kind === "video" || a.kind === "image"));
  if (meta.canvas === "footage" && !footage) return undefined;
  return ratioOfSize(p.settings.width, p.settings.height);
}

/** 记下用户的一句要求（同一句不重复，最多 20 句） */
export function withAsk(b: Storyboard, ask?: string): Storyboard {
  const text = ask?.trim().slice(0, 400);
  if (!text || b.asks.includes(text)) return b;
  return { ...b, asks: [...b.asks, text].slice(-20) };
}

/**
 * 出 3 个方向。more：「换三个」，之前出过的方向名不再用。ask：用户顺带说的想法（「用厨房里的东西讲」）。
 * 已有分镜时也能重出方向；分镜要等用户选了新方向才换。
 */
export async function draftDirections(services: Services, b: Storyboard, o: { more?: boolean; ask?: string; signal?: AbortSignal } = {}): Promise<Storyboard> {
  const withIt = withAsk(b, o.ask);
  const avoid = o.more ? [...new Set([...withIt.avoid, ...withIt.directions.map((d) => d.name)])].slice(-12) : withIt.avoid;
  const aspect = await fixedRatio(services, b.projectId);
  const r = await proposeVibeDirections(withIt.brief.topic, { avoid: avoid.length ? avoid.join("、") : undefined, userBrief: userBrief(withIt), signal: o.signal, usage: usage(services, b.projectId, "出方向"), ...(isLongBrief(withIt) ? { long: { seconds: longSeconds(withIt) } } : {}), ...(aspect ? { aspect } : {}) });
  // the AI sometimes labels a name (「推荐｜冰块的行李箱」): the label is the card's job, not the name's
  const directions = r.directions.slice(0, 3).map((d) => directionFrom({ ...d, name: cleanName(d.name) }));
  const did = [
    `想清楚这条片讲的一件事：${r.oneThing.core}`,
    `看完要记住的一句：${r.oneThing.takeaway}`,
    `贯穿的例子：${r.oneThing.example}`,
    ...(avoid.length ? [`避开了之前出过的：${avoid.join("、")}`] : []),
    ...(withIt.asks.length ? [`照你的要求：${withIt.asks.at(-1)}`] : []),
  ];
  return withChat({ ...withIt, oneThing: r.oneThing, directions, avoid, scripts: {}, samples: {}, outlines: {} }, { who: "ai", text: `想了 ${directions.length} 个方向，挑一个。都不想要，就直接说你的想法。每个方向的第 1 镜正在出示意图。`, did });
}

/** 分镜里的反差、落点是第几镜（1 起） */
const marks = (shots: readonly Shot[]) => ({ turn: shots.findIndex(isTurn) + 1, landing: shots.findIndex(isLanding) + 1 });

/** 估的总长（按字数；生成成品时按小节定准） */
export const roughSeconds = (shots: readonly Shot[]): number => round1(shots.reduce((t, s) => t + s.seconds, 0));

/** 按一个方向写分镜（挑方向时三个方向先各写一份，选了就直接用） */
/** 一条片子至少几镜（AI 偶尔只写三镜，像几句开头）：60 秒至少 4 镜，长片按每 15 秒一镜 */
export const enoughShots = (seconds: number): number => Math.max(4, Math.round(seconds / 15));

export async function writeDirectionScript(services: Services, b: Storyboard, index: number, signal?: AbortSignal): Promise<VibeShotT[]> {
  const d = b.directions[index];
  if (!d || !b.oneThing) throw new Error("没有这个方向：先出方向");
  // at most what a storyboard can be written for now (12 shots, about 90 s), also for a board asked longer before
  const seconds = targetSeconds(b.brief.seconds);
  const write = (again: boolean) => writeVibeScript(b.brief.topic, b.oneThing!, d as unknown as VibeDirection, {
    seconds, signal, usage: usage(services, b.projectId, `写分镜：${d.name}`),
    userBrief: [userBrief(b), again ? `上一次只写了几镜：这次按 ${seconds} 秒写完整的一条，至少 ${enoughShots(seconds)} 镜，从开头一直写到落点。` : undefined].filter(Boolean).join("\n") || undefined,
  });
  const first = await write(false);
  if (first.length >= enoughShots(seconds)) return first;
  const second = await write(true);
  return second.length > first.length ? second : first;
}

/** 长片：按一个方向写大纲（挑方向时三个方向先各写一份，选了就直接用） */
export async function writeDirectionOutline(services: Services, b: Storyboard, index: number, signal?: AbortSignal): Promise<Part[]> {
  const d = b.directions[index];
  if (!d || !b.oneThing) throw new Error("没有这个方向：先出方向");
  const outline = await writeVibeOutline(b.brief.topic, b.oneThing, d as unknown as VibeDirection, { seconds: longSeconds(b), signal, usage: usage(services, b.projectId, `写大纲：${d.name}`), userBrief: userBrief(b) });
  return outline.map((x) => Part.parse({ id: newId("part"), ...x }));
}

/** 写好的一段：镜头（都带这一段的 partId）和这一段的账（AI 没交账时没有） */
export interface WrittenPart { shots: Shot[]; said?: Said }

/**
 * 长片：写第 k 段（0 起）的镜头，从上一段最后两镜接着走，带着前面各段的账（outline 里前面的段，改过的用改过的），
 * 写完记下这一段的账。
 */
export async function writeDirectionPart(services: Services, b: Storyboard, index: number, outline: readonly Part[], k: number, before: readonly Shot[], signal?: AbortSignal): Promise<WrittenPart> {
  const d = b.directions[index];
  const part = outline[k];
  if (!d || !b.oneThing || !part) throw new Error("没有这一段：先写大纲");
  const books = ledgerPrompt(outline.slice(0, k), { last: k === outline.length - 1 });
  let answer: SaidAnswer | undefined;
  const vibes = await writeVibePart(b.brief.topic, b.oneThing, d as unknown as VibeDirection, outline, k, {
    prev: before.slice(-2).map((s) => vibeOf(s) as VibeShotT), signal, usage: usage(services, b.projectId, `写第 ${k + 1} 段：${d.name}`), userBrief: userBrief(b),
    said: { text: books.text, answer: SaidAnswer, onAnswer: (a) => { answer = a; } },
  });
  const shots = vibes.map((v) => ({ ...shotFromVibe(v), partId: part.id }));
  return { shots, ...(answer ? { said: saidFrom(answer, books.table, shots) } : {}) };
}

/** 写好一段以后的大纲：这一段换上新账 */
export const withWritten = (outline: readonly Part[], k: number, w: WrittenPart): Part[] => withSaid(outline, outline[k]!.id, w.said);

/** 秒数说成「约 3 分 40 秒」「约 50 秒」 */
export const aboutLong = (s: number): string => (s >= 60 ? `约 ${Math.floor(s / 60)} 分${Math.round(s % 60) ? ` ${Math.round(s % 60)} 秒` : "钟"}` : `约 ${Math.round(s)} 秒`);

/**
 * 选一个方向，写分镜。画幅跟着方向（项目画布一起改），音乐和风格存成这条片子的。重选方向时整条分镜重写，
 * 画面和旁白都没变的镜头留下做好的东西（keepMade）。长片这里只写大纲和第 1 段（挑方向时预写过就直接用），
 * 后面几段由写分镜的任务接着一段一段写（flow.ts writeChosen）。
 */
export async function chooseDirection(services: Services, b: Storyboard, index: number, signal?: AbortSignal): Promise<Storyboard> {
  const d = b.directions[index];
  if (!d) throw new Error("没有这个方向：先出方向");
  if (!b.oneThing) throw new Error("方向缺「一件事」：重新出一次方向");
  const long = isLongBrief(b);
  // the storyboard written with the direction's opening, unless it came out too short to be a film. A long one: its
  // outline and first part (written while picking, or now)
  const kept = b.scripts[String(index)];
  const planned = long ? (b.outlines[String(index)]?.length ? b.outlines[String(index)]! : await writeDirectionOutline(services, b, index, signal)) : [];
  // the first part written while picking keeps its books on the outline; written now, its books go there
  const first = long && !(kept?.length && b.outlines[String(index)]?.length) ? await writeDirectionPart(services, b, index, planned, 0, [], signal) : null;
  const outline = first ? withWritten(planned, 0, first) : planned;
  const fresh = long
    ? first?.shots ?? (kept ?? []).map((v) => ({ ...shotFromVibe(v), partId: outline[0]!.id }))
    : (kept && kept.length >= enoughShots(targetSeconds(b.brief.seconds)) ? kept : await writeDirectionScript(services, b, index, signal)).map((v) => shotFromVibe(v));
  const shots = keepMade(b.shots, fresh);
  // the user's own picture size stays; only an automatic one follows the direction
  const fixed = await fixedRatio(services, b.projectId);
  const ratio = fixed ?? ratioOf(d.aspect);
  const p = await services.store.get(b.projectId);
  const size = RATIO_SIZE[ratio];
  if (!fixed && (p.settings.width !== size.width || p.settings.height !== size.height)) {
    await services.store.edit(b.projectId, [{ type: "updateSettings", patch: size }], { author: "system", label: `分镜：画幅改成 ${ratio}` });
  }
  const m = marks(shots);
  const next: Storyboard = {
    ...b, chosen: index, chosenName: d.name, shots, parts: outline, music: d.music, style: d.style, brief: { ...b.brief, ratio },
    film: undefined, producing: false, compose: { ...b.compose, at: undefined },
  };
  const did = [
    fixed ? `画幅 ${ratio}，照你选的` : `画幅 ${ratio}，跟着方向`,
    `音乐 ${d.music.bpm} 拍/分，${d.mood || "本机做的"}，不花钱`,
    "长度先按字数估，生成成品时按音乐的小节定准",
    "每镜先出一张示意图，点「生成成品」才做成动画",
  ];
  const where = [m.turn ? `第 ${m.turn} 镜出意外` : "", m.landing ? `第 ${m.landing} 镜揭晓答案` : ""].filter(Boolean).join("，");
  if (long) {
    const said = `按「${d.name}」写好了大纲：分 ${outline.length} 段，${aboutLong(outlineSeconds(outline))}。第 1 段 ${shots.length} 镜，接着一段一段写后面的。`;
    return withChat(withChat(next, { who: "me", text: `用「${d.name}」` }), { who: "ai", text: said, did: [...did.slice(0, 2), `大纲：${outline.map((x, i) => `${i + 1}. ${x.title}`).join("　")}`, "写好一段就放上来、出这一段的示意图"] });
  }
  return withChat(withChat(next, { who: "me", text: `用「${d.name}」` }), { who: "ai", text: `按「${d.name}」写好了 ${shots.length} 镜，约 ${Math.round(roughSeconds(shots))} 秒${where ? `。${where}` : ""}。`, did });
}

// ---------- 一句话改 ----------

const ReviseOne = z.object({ shot: VibeShot, note: z.string().describe("一句话：改了什么") });
const ReviseAll = z.object({
  shots: z.array(VibeShot).max(12), note: z.string().describe("一句话：改了什么"), changed: z.array(z.number()).describe("改了哪几镜（1 起）"),
  seconds: z.number().describe("用户要全片多长（秒）：说了几分钟几秒、「长一点」「分段讲」才填，没说长短填 0"),
});

/** 给 AI 看的开头：题目、一件事、选的方向 */
export function headOf(b: Storyboard): string {
  const d = b.chosen !== undefined ? b.directions[b.chosen] : undefined;
  return [
    `题目：${b.brief.topic}`,
    b.oneThing ? `一件事：${b.oneThing.core}；看完记住：${b.oneThing.takeaway}` : "",
    d ? `方向「${d.name}」：${d.oneLine}｜主角：${d.protagonist}${d.emotion ? `｜情绪：${d.emotion}` : ""}` : "",
  ].filter(Boolean).join("\n");
}

/** 给 AI 看的分镜：短片整条；长片改一镜时只给大纲、这一镜所在的段和前后各一镜（整条几十镜太长） */
function boardText(b: Storyboard, shotId?: string): string {
  const shots = b.shots.map((s, i) => ({ n: i + 1, ...vibeOf(s) }));
  const g = shotId && isLong(b) ? partOfShot(b, shotId) : null;
  if (!g?.part) return `${headOf(b)}\n现在的分镜（JSON）：\n${JSON.stringify(shots)}`;
  const shown = shots.slice(Math.max(0, g.from - 1), g.from + g.shots.length + 1);
  return `${headOf(b)}\n${outlineText(b.parts)}\n这一镜在第 ${g.index + 1} 段「${g.part.title}」。这一段的分镜，前后各带一镜（JSON，n 是全片的第几镜）：\n${JSON.stringify(shown)}`;
}

/** 写回的镜头里，留下来（id 没变）但旁白改了、动画已经做过的：标「要重做」（在做它的地方重做） */
export function markSpoken(old: readonly Shot[], shots: readonly Shot[]): { shots: Shot[]; redo: RedoItem[] } {
  const redo: RedoItem[] = [];
  const marked = shots.map((s) => {
    const was = old.find((x) => x.id === s.id);
    if (!was || was.narration.trim() === s.narration.trim() || s.clip.status === "none") return s;
    redo.push({ part: "clip", why: "旁白改了", paid: false });
    return { ...s, stale: [...new Set([...s.stale, "clip" as const])] };
  });
  return { shots: marked, redo };
}

const RULES = `- 规矩和写分镜时一样：lines 只放旁白正在说的关键词（每行 8 个字以内，最多 2 行）；narration 口语，12–22 个字；2–4 个节拍，每拍给观众一个新东西（靠画面和动作，不靠加字）；每个节拍一个新构图，主角每一镜都在。
- 第一镜的前 3 秒要点题；至少一镜 role 是「反差」、一镜是「落点」，落点那一镜最后停住。
- 人名、年份、数字只用确定无疑的。`;

export type ReviseScope = { shotId?: string };
/** 长片按段改了什么（段号都是改完以后大纲里的，1 起） */
export interface PartsChanged {
  /** 重写了的段 */
  revised: number[];
  /** 新加的段（段名） */
  added: string[];
  /** 删掉的段（段名） */
  removed: string[];
  /** 段的顺序变了 */
  moved: boolean;
  /** 改到一半以上的段（重写的加删掉的）：这一版先收进之前的版本 */
  big: boolean;
  /** 短片改成了长片：分几段、大纲加起来多长（秒） */
  grown?: { parts: number; seconds: number };
}
export interface Revised { board: Storyboard; note: string; redo: RedoItem[]; changed: number[]; parts?: PartsChanged }
/** AI 写好的一句话改：apply 写回；longer：短片整条改时用户要的长度超过短片（秒） */
export interface Revising { apply: (now: Storyboard) => Revised; longer?: number }

/**
 * 用一句话改：给了 shotId 只改那一镜（其余不动，只有它标「要重做」）；没给就按这句话改整条，没被改到的镜头一字不动，
 * 做好的东西留着。返回的 apply 用写回时的分镜（AI 写的时候分镜可能被别处改过）。整条改时用户要的长度超过短片，
 * 带回 longer：改不改成长片由调用的地方定（flow.ts writeAsked）。
 */
export async function reviseBoard(services: Services, b: Storyboard, ask: string, scope: ReviseScope = {}, signal?: AbortSignal): Promise<Revising> {
  if (!b.shots.length) throw new Error("还没有分镜：先选一个方向");
  const text = ask.trim();
  if (!text) throw new Error("说一句要怎么改");
  if (scope.shotId) {
    const i = b.shots.findIndex((s) => s.id === scope.shotId);
    if (i < 0) throw new Error("没有这一镜");
    const a = await runStructured(`${boardText(b, scope.shotId)}\n\n用户说：${text}\n\n只改第 ${i + 1} 镜，别的镜头不动。改完这一镜还要和前后镜接得上。\n${RULES}\n\n只回答 JSON：{ "shot": {...}, "note": "..." }。`, ReviseOne, { signal, usage: usage(services, b.projectId, `改第 ${i + 1} 镜`) });
    return {
      apply: (now) => {
        const s = now.shots.find((x) => x.id === scope.shotId);
        if (!s) throw new Error("这一镜已经被删掉了");
        const fresh = shotFromVibe(a.shot, s.id);
        const r = editShot(now, s.id, { picture: fresh.picture, narration: fresh.narration, mood: fresh.mood, lines: fresh.lines, moves: fresh.moves, energy: fresh.energy });
        const n = now.shots.indexOf(s) + 1;
        return { board: r.board, note: a.note, redo: r.redo, changed: [n] };
      },
    };
  }
  const a = await runStructured(`${boardText(b)}\n\n用户说：${text}\n\n按这句话改整条分镜。没被这句话影响的镜头原样照抄（一个字都不改），改了哪几镜写进 changed。镜头数可以增减，但别为了改而改。\n${RULES}\n- 全片现在约 ${Math.round(roughSeconds(b.shots))} 秒。用户要全片改长、改短时，seconds 填要的总秒数（「长一点」没说多少按现在的一倍半，「分段讲」没说多长填 180），没说长短填 0。\n\n只回答 JSON：{ "shots": [...], "note": "...", "changed": [...], "seconds": 0 }。`, ReviseAll, { signal, usage: usage(services, b.projectId, "按一句话改分镜") });
  if (a.shots.length < 3) throw new Error("AI 改出来的分镜少于三镜，没用它");
  const want = Math.round(Number(a.seconds) || 0);
  return {
    ...(wantsParts(want) ? { longer: want } : {}),
    apply: (now) => {
      const shots = keepMade(now.shots, a.shots.map((v) => shotFromVibe(v)));
      // a shot kept from before but changed in its words only: it is redone where it was made
      const { shots: marked, redo } = markSpoken(now.shots, shots);
      return { board: { ...now, shots: marked }, note: a.note, redo, changed: a.changed.filter((n) => n >= 1 && n <= shots.length) };
    },
  };
}
