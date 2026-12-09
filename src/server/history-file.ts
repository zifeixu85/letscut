import { createHash } from "node:crypto";
import type { Project } from "../core/model.ts";
import { applyDiff, diffJson, type Diff } from "./base/json-diff.ts";
import type { Transaction } from "./store.ts";

/**
 * How a project's undo steps are kept in history.json (server-base.md 10.2, 做法 B). In memory every
 * step still holds the whole project as it was before it (`before`), so undo, redo and backfill are unchanged; only the
 * file is smaller:
 * - each step stores how to get its `before` back from the state after it (the next step's `before`, or for the newest
 *   step the project itself), as a difference (base/json-diff.ts); every CHECKPOINT-th step, counted from the newest,
 *   stores its `before` whole, so a step that cannot be read costs only the steps down to the next whole one;
 * - each step carries a short checksum of its `before`: a step that does not come out exactly is not used;
 * - the file says its format (`format: 2`); a list of whole snapshots (written before) is format 1 and is read as it
 *   is; a newer format is not read and the project is not written back (the store opens it read-only).
 * A real data check (scripts/history-roundtrip.mjs) converts every project of a data folder and undoes and redoes each
 * step against the old format.
 */

export const HISTORY_FORMAT = 2;
export const CHECKPOINT = 20;

interface StoredStep extends Omit<Transaction, "before"> {
  /** sha1 of JSON.stringify(before), first 12 hex */
  sum: string;
  /** a whole snapshot (a checkpoint) */
  full?: unknown;
  /** how to get `before` from the state after this step */
  patch?: Diff;
}

const hash = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, 12);

/** checksum of each in-memory snapshot (snapshots are never changed in place), and the difference back to it */
const sums = new WeakMap<object, string>();
const patches = new WeakMap<object, { ref: object; patch: Diff | undefined }>();

/**
 * One save's view of the snapshots as they are on disk (a JSON round trip: fields set to undefined are gone), so
 * differences are taken between what is written and read back. Only for this save: kept longer, these deep copies
 * would stop the snapshots in memory from sharing what they have in common.
 */
function writer() {
  const plain = new Map<object, unknown>();
  const asWritten = (p: object): unknown => {
    let v = plain.get(p);
    if (v === undefined) { v = JSON.parse(JSON.stringify(p)); plain.set(p, v); }
    return v;
  };
  return {
    sumOf: (p: object): string => {
      let s = sums.get(p);
      if (!s) { s = hash(JSON.stringify(p)); sums.set(p, s); }
      return s;
    },
    /** the difference from `ref` back to `before`, kept per pair: a save recomputes only the newest step's */
    patchOf: (before: object, ref: object): Diff | undefined => {
      const hit = patches.get(before);
      if (hit && hit.ref === ref) return hit.patch;
      const patch = diffJson(asWritten(ref), asWritten(before));
      patches.set(before, { ref, patch });
      return patch;
    },
  };
}

/** The text of history.json for these steps (oldest first) and the project as it is now. */
export function encodeHistory(undo: readonly Transaction[], project: Project): string {
  const { sumOf, patchOf } = writer();
  const steps: StoredStep[] = new Array(undo.length);
  let ref: object = project;
  for (let k = undo.length - 1; k >= 0; k--) {
    const { before, ...rest } = undo[k]!;
    const fromNewest = undo.length - 1 - k;
    const whole = fromNewest > 0 && fromNewest % CHECKPOINT === 0;
    const patch = whole ? undefined : patchOf(before, ref);
    steps[k] = { ...rest, sum: sumOf(before), ...(whole ? { full: before } : patch ? { patch } : {}) };
    ref = before;
  }
  return JSON.stringify({ format: HISTORY_FORMAT, steps });
}

export interface DecodedHistory {
  undo: Transaction[];
  /** steps that could not be brought back, newest first (their labels), when there were any */
  lost?: string[];
  /** written by a newer version: not read, and the project must not be written back */
  newer?: boolean;
}

/** a snapshot of this project (the checksum has already said it is exactly the one written) */
const fits = (p: unknown, id: string): boolean => (p as { id?: unknown }).id === id && Array.isArray((p as { tracks?: unknown }).tracks);

/**
 * The undo steps from history.json's parsed content. `written`: project.json as it is in the file (parsed, without
 * schemaVersion), the newest step's starting point. A step whose `before` does not come out (the difference does not
 * apply, the checksum or the project check fails) is dropped, with every step older than it down to the next whole
 * snapshot; the steps from there down are read again from that snapshot. Throws when it is not a history at all.
 */
export function decodeHistory(raw: unknown, written: unknown, projectId: string): DecodedHistory {
  if (Array.isArray(raw)) return { undo: raw as Transaction[] }; // format 1: whole snapshots, checked by the caller
  const file = raw as { format?: unknown; steps?: unknown } | null;
  if (!file || typeof file !== "object" || typeof file.format !== "number" || !Array.isArray(file.steps)) throw new Error("not a history file");
  if (file.format > HISTORY_FORMAT) return { undo: [], newer: true };
  const steps = file.steps as StoredStep[];
  const out: Array<Transaction | null> = new Array(steps.length).fill(null);
  const lost: string[] = [];
  let ref: unknown = written;
  let broken = false;
  for (let k = steps.length - 1; k >= 0; k--) {
    const { sum, full, patch, ...rest } = steps[k]!;
    let before: unknown = null;
    if (full !== undefined) {
      before = full;
      broken = false;
    } else if (!broken) {
      try { before = applyDiff(ref, patch); } catch { before = null; }
    }
    const good = before !== null && typeof before === "object" && hash(JSON.stringify(before)) === sum && fits(before, projectId);
    if (good) {
      out[k] = { ...(rest as Omit<Transaction, "before">), before: before as Project };
      // what the next save would compute again is known now: its checksum and its difference
      sums.set(before as object, sum);
      if (patch && ref !== written) patches.set(before as object, { ref: ref as object, patch });
      ref = before;
    } else {
      lost.push(rest.label);
      broken = true;
    }
  }
  const undo = out.filter((t): t is Transaction => t !== null);
  return lost.length ? { undo, lost } : { undo };
}
