import { z } from "zod";

/**
 * A transition from a clip to the clip that follows it on the same track, stored on the first of the two
 * (like 剪映 does). It is centred on the cut and takes half its duration from each side; the timeline keeps
 * its length. `type` is an id from core/transitions/catalog.ts, `duration` is in µs.
 */
export const Direction = z.enum(["left", "right", "up", "down"]);
export type Direction = z.infer<typeof Direction>;

export const Transition = z.object({
  type: z.string().min(1).max(40),
  duration: z.number().int().positive(),
  /** for the transitions that move one way (推移, 擦除) */
  direction: Direction.optional(),
  /** switched off (剪映's 停用, V): stays on the cut and on the timeline, but does not play or export */
  disabled: z.boolean().optional(),
});
export type Transition = z.infer<typeof Transition>;
