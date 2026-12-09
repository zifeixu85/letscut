import { z } from "zod";
import { US } from "../../core/model.ts";
import { MAX_DURATION, TRANSITION_TYPES, directionName, transitionType } from "../../core/transitions/catalog.ts";
import { Direction } from "../../core/transitions/model.ts";
import { addTransitionOps, applyToTrackOps, removeTransitionOps } from "../../core/transitions/ops.ts";
import { projectCuts, projectTransitions, type Cut } from "../../core/transitions/timing.ts";
import { registerTool } from "../tools.ts";

/**
 * AI tools for transitions (src/core/transitions). Seconds outside, µs inside. The AI adds
 * transitions only when asked (or when a chosen style brings them), and proposes before adding many.
 */

const sec = (us: number) => Math.round(us / 1000) / 1000;
const ProjectId = z.string().describe("项目 id，如 prj_xxx");
const KINDS = TRANSITION_TYPES.map((t) => `${t.id} (${t.name}, ${t.duration / US} s: ${t.use}${t.directions ? "; direction left/right/up/down" : ""})`).join("; ");

const WHEN = "Add transitions only when the user asks for them (加转场 / 转场 / 过渡) or a style they chose brings them — never on your own while editing. "
  + "Before adding more than one, offer 2–3 plans (in 逐步确认 with offer_choices), e.g. 「只在换段落处用闪黑」 or 「场景之间都用 0.5 秒叠化」, then apply the chosen one in one call. "
  + "Good places: between sections or chapters, switching between the speaker and a full-screen graphic or B-roll, a jump in time or place, list items one after another. "
  + "Not on the ordinary cuts inside talking-head speech (jump cuts are the rhythm there). Keep one or two kinds per video, at the same length. "
  + "A transition sits on the cut between two touching clips on a picture track, centred on it: the video keeps its length and the sound stays a hard cut.";

registerTool({
  name: "list_transitions",
  title: "转场：看看能加在哪",
  description: `The transition kinds and every cut where one can go (two touching clips on a picture track), with what is on it now. ${WHEN} Kinds: ${KINDS}.`,
  input: z.object({ projectId: ProjectId }),
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const now = new Map(projectTransitions(p, { withDisabled: true }).map((x) => [x.a.id, x]));
    const name = (id: string) => {
      const c = p.tracks.flatMap((t) => t.clips).find((x) => x.id === id);
      const a = c?.assetId ? p.assets.find((x) => x.id === c.assetId) : undefined;
      return c?.label ?? a?.name ?? id;
    };
    return {
      kinds: TRANSITION_TYPES.map((t) => ({ type: t.id, name: t.name, seconds: t.duration / US, use: t.use, directions: t.directions })),
      cuts: projectCuts(p).slice(0, 300).map((c) => {
        const t = now.get(c.a.id);
        return {
          at: sec(c.at), track: c.track.name, trackId: c.track.id, from: { clipId: c.a.id, name: name(c.a.id) }, to: { clipId: c.b.id, name: name(c.b.id) },
          transition: t ? { type: t.type.id, name: t.type.name, seconds: sec(t.duration), direction: t.direction, ...(t.disabled ? { disabled: true } : {}) } : null,
        };
      }),
    };
  },
});

const Item = z.object({
  clipId: z.string().optional().describe("the first clip of the pair (the transition goes to the clip after it)"),
  at: z.number().nonnegative().optional().describe("or the cut's time in seconds (the nearest cut within 0.5 s)"),
  type: z.string().describe(`one of: ${TRANSITION_TYPES.map((t) => t.id).join(", ")}`),
  seconds: z.number().min(0.1).max(MAX_DURATION / US).optional().describe("length; the kind's default (as in 剪映) when left out"),
  direction: Direction.optional(),
});

function findCut(cuts: Cut[], item: z.infer<typeof Item>): Cut | undefined {
  if (item.clipId) return cuts.find((c) => c.a.id === item.clipId);
  if (item.at === undefined) return undefined;
  const at = item.at * US;
  const near = cuts.filter((c) => Math.abs(c.at - at) <= 0.5 * US).sort((x, y) => Math.abs(x.at - at) - Math.abs(y.at - at));
  return near[0];
}

registerTool({
  name: "set_transitions",
  title: "转场：加上或换掉",
  description: `Put transitions on cuts (by the first clip's id or the cut's time; see list_transitions), or one transition on every cut of a track with allOfTrack. Replaces what is there. One undo step. ${WHEN} Kinds: ${KINDS}.`,
  input: z.object({
    projectId: ProjectId,
    items: z.array(Item).max(200).optional(),
    allOfTrack: z.object({ trackId: z.string(), type: z.string(), seconds: z.number().min(0.1).max(MAX_DURATION / US).optional(), direction: Direction.optional() }).optional(),
  }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const cuts = projectCuts(p);
    const ops = [];
    const missed: string[] = [];
    for (const item of i.items ?? []) {
      if (!transitionType(item.type)) throw new Error(`没有这种转场：${item.type}。可用：${TRANSITION_TYPES.map((t) => t.id).join("、")}`);
      const cut = findCut(cuts, item);
      if (!cut) { missed.push(item.clipId ?? `${item.at} s`); continue; }
      ops.push(...addTransitionOps(cut, { type: item.type, duration: item.seconds === undefined ? undefined : Math.round(item.seconds * US), direction: item.direction }));
    }
    if (i.allOfTrack) {
      const a = i.allOfTrack;
      if (!transitionType(a.type)) throw new Error(`没有这种转场：${a.type}`);
      ops.push(...applyToTrackOps(p, a.trackId, { type: a.type, duration: a.seconds === undefined ? undefined : Math.round(a.seconds * US), direction: a.direction }));
    }
    if (!ops.length) return { message: missed.length ? `没找到这些切点：${missed.join("、")}（两段画面要在同一条画面轨上首尾相接）` : "没有变化" };
    const r = await ctx.services.store.edit(i.projectId, ops, { author: ctx.author, label: `加转场（${ops.length} 个）`, turnId: ctx.turnId });
    const placed = projectTransitions(r.project).map((x) => ({ at: sec(x.at), type: x.type.id, name: x.type.name, seconds: sec(x.duration), ...(x.direction ? { direction: directionName(x.direction) } : {}) }));
    return { version: r.project.version, set: ops.length, ...(missed.length ? { notFound: missed } : {}), transitions: placed };
  },
});

registerTool({
  name: "clear_transitions",
  title: "转场：去掉",
  description: "Remove transitions: those after the given clips (the first clip of each pair), or all of them with all=true. One undo step.",
  input: z.object({ projectId: ProjectId, clipIds: z.array(z.string()).max(500).optional(), all: z.boolean().optional() }),
  mutates: true,
  handler: async (ctx, i) => {
    const p = await ctx.services.store.get(i.projectId);
    const ids = i.all ? projectTransitions(p, { withDisabled: true }).map((x) => x.a.id) : (i.clipIds ?? []);
    if (!ids.length) return { message: "没有要去掉的转场" };
    const r = await ctx.services.store.edit(i.projectId, removeTransitionOps(ids), { author: ctx.author, label: `去掉转场（${ids.length} 个）`, turnId: ctx.turnId });
    return { version: r.project.version, removed: ids.length };
  },
});
