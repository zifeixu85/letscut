/**
 * The difference between two JSON values, and putting it back (server-base.md 10.2: a project's undo steps stored as
 * what changed instead of whole snapshots). `applyDiff(from, diffJson(from, to))` gives a value that serialises exactly
 * like `to` (same keys in the same order, same array order), which the undo history relies on.
 * - objects: per key; keys added, removed or changed, and the key order when it is not what applying would give;
 * - arrays whose items all carry a distinct string `id` on both sides (assets, tracks, clips): per id, plus the order;
 * - other arrays of the same length: per index; anything else is replaced whole.
 * Pure data in, pure data out (JSON-safe), no dependency.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** a change: replace whole, or change parts of an object / array */
export type Diff =
  | { s: Json } // set
  | { o: Record<string, Diff>; d?: string[]; k?: string[] } // object: changed keys, deleted keys, key order
  | { i: Record<string, Diff>; n: string[]; a?: Record<string, Json> } // array by id: changed, new order of ids, added items
  | { x: Record<number, Diff> }; // array by index (same length)

const isObj = (v: unknown): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

function idsOf(arr: Json[]): string[] | null {
  const ids: string[] = [];
  for (const x of arr) {
    if (!isObj(x) || typeof x.id !== "string") return null;
    ids.push(x.id);
  }
  return new Set(ids).size === ids.length ? ids : null;
}

/** the change from `from` to `to`; undefined when they are the same */
export function diffJson(from: unknown, to: unknown): Diff | undefined {
  if (same(from, to)) return undefined;
  if (isObj(from) && isObj(to)) {
    const o: Record<string, Diff> = {};
    for (const k of Object.keys(to)) {
      if (!(k in from)) o[k] = { s: to[k]! };
      else {
        const d = diffJson(from[k], to[k]);
        if (d) o[k] = d;
      }
    }
    const d = Object.keys(from).filter((k) => !(k in to));
    // the order applying would give: from's keys (minus deleted), then the new ones in to's order
    const naive = [...Object.keys(from).filter((k) => k in to), ...Object.keys(to).filter((k) => !(k in from))];
    const order = Object.keys(to);
    return { o, ...(d.length ? { d } : {}), ...(naive.join("\u0000") !== order.join("\u0000") ? { k: order } : {}) };
  }
  if (Array.isArray(from) && Array.isArray(to)) {
    const fromIds = idsOf(from);
    const toIds = idsOf(to);
    if (fromIds && toIds) {
      const before = new Map(from.map((x) => [(x as { id: string }).id, x]));
      const i: Record<string, Diff> = {};
      const a: Record<string, Json> = {};
      for (const x of to) {
        const id = (x as { id: string }).id;
        if (!before.has(id)) a[id] = x;
        else {
          const d = diffJson(before.get(id), x);
          if (d) i[id] = d;
        }
      }
      return { i, n: toIds, ...(Object.keys(a).length ? { a } : {}) };
    }
    if (from.length === to.length) {
      const x: Record<number, Diff> = {};
      for (let k = 0; k < to.length; k++) {
        const d = diffJson(from[k], to[k]);
        if (d) x[k] = d;
      }
      return { x };
    }
  }
  return { s: to as Json };
}

/** `from` with the change put on it (a new value; `from` is not changed). Throws when the change does not fit. */
export function applyDiff<T = unknown>(from: unknown, diff: Diff | undefined): T {
  if (!diff) return from as T;
  if ("s" in diff) return structuredClone(diff.s) as T;
  if ("o" in diff) {
    if (!isObj(from)) throw new Error("diff: an object change on something that is not an object");
    const out: Record<string, unknown> = {};
    const gone = new Set(diff.d ?? []);
    for (const k of Object.keys(from)) if (!gone.has(k)) out[k] = k in diff.o ? applyDiff(from[k], diff.o[k]) : from[k];
    for (const k of Object.keys(diff.o)) if (!(k in from)) out[k] = applyDiff(undefined, diff.o[k]);
    if (!diff.k) return out as T;
    const ordered: Record<string, unknown> = {};
    for (const k of diff.k) {
      if (!(k in out)) throw new Error(`diff: key ${k} in the order but not in the value`);
      ordered[k] = out[k];
    }
    return ordered as T;
  }
  if ("i" in diff) {
    if (!Array.isArray(from)) throw new Error("diff: an array change on something that is not an array");
    const byId = new Map(from.map((x) => [(x as { id?: unknown }).id, x]));
    return diff.n.map((id) => {
      if (diff.a && id in diff.a) return structuredClone(diff.a[id]);
      if (!byId.has(id)) throw new Error(`diff: item ${id} is not there`);
      return id in diff.i ? applyDiff(byId.get(id), diff.i[id]) : byId.get(id);
    }) as T;
  }
  if (!Array.isArray(from)) throw new Error("diff: an array change on something that is not an array");
  return from.map((x, k) => (k in diff.x ? applyDiff(x, diff.x[k]) : x)) as T;
}
