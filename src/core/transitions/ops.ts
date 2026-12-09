import type { Project } from "../model.ts";
import type { OpInput } from "../ops.ts";
import { MAX_DURATION, MIN_DURATION, directionOf, transitionType } from "./catalog.ts";
import type { Direction, Transition } from "./model.ts";
import { trackCuts, transitionOf, type Cut } from "./timing.ts";

/**
 * Edits for transitions. They go through the ordinary clip ops (updateClip / unsetClipFields on the first clip
 * of the pair), so they share the undo history with everything else.
 */

/** The op that sets (or with null removes) the transition after `clipId`. */
export function transitionOp(clipId: string, t: Transition | null): OpInput {
  // typed loosely: Clip.transition and the "transition" field of unsetClipFields arrive with the model patch
  //; until then the ops parse and the field is dropped
  const op = t ? { type: "updateClip", clipId, patch: { transition: t } } : { type: "unsetClipFields", clipId, fields: ["transition"] };
  return op as unknown as OpInput;
}

export interface TransitionChoice {
  type: string;
  /** µs; the type's default when left out */
  duration?: number;
  direction?: Direction;
  /** switched off (停用) */
  disabled?: boolean;
}

/** A transition as stored: a known type, its duration in range, a direction only when the type has one. */
export function makeTransition(choice: TransitionChoice): Transition {
  const type = transitionType(choice.type);
  if (!type) throw new Error(`没有这种转场：${choice.type}`);
  const duration = Math.round(Math.min(MAX_DURATION, Math.max(MIN_DURATION, choice.duration ?? type.duration)));
  const direction = directionOf(type, choice.direction);
  return { type: type.id, duration, ...(direction ? { direction } : {}), ...(choice.disabled ? { disabled: true } : {}) };
}

/** Put a transition on one cut. */
export const addTransitionOps = (cut: Cut, choice: TransitionChoice): OpInput[] => [transitionOp(cut.a.id, makeTransition(choice))];

/** The same transition on every cut of a track (「应用到本轨所有切点」, one undo step). */
export function applyToTrackOps(p: Project, trackId: string, choice: TransitionChoice): OpInput[] {
  const track = p.tracks.find((t) => t.id === trackId);
  if (!track) return [];
  const t = makeTransition(choice);
  return trackCuts(track, p.settings.fps).map((cut) => transitionOp(cut.a.id, t));
}

/** Change part of an existing transition (type, duration or direction). */
export function updateTransitionOps(p: Project, clipId: string, patch: Partial<TransitionChoice>): OpInput[] {
  const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const now = clip && transitionOf(clip);
  if (!now) return [];
  const nextType = patch.type ?? now.type;
  // a new type starts at its own default length unless a length is given too
  const duration = patch.duration ?? (patch.type && patch.type !== now.type ? undefined : now.duration);
  // a switched-off transition stays off while it is changed
  return [transitionOp(clipId, makeTransition({ type: nextType, duration, direction: patch.direction ?? now.direction, disabled: patch.disabled ?? now.disabled }))];
}

/** Switch a transition off or back on (剪映's 停用, V): it keeps its place, kind and length. */
export function toggleTransitionOps(p: Project, clipId: string): OpInput[] {
  const clip = p.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  const now = clip && transitionOf(clip);
  return now ? updateTransitionOps(p, clipId, { disabled: !now.disabled }) : [];
}

/** Remove the transitions after these clips. */
export const removeTransitionOps = (clipIds: readonly string[]): OpInput[] => clipIds.map((id) => transitionOp(id, null));
