import { discardStaged, inspectSource, type Staged } from "./library.ts";

/**
 * Sources being looked at on a review card (settings page or a chat install card), by staging id: the client never
 * sends the source back, only the id. A card nobody answers is cleaned up after an hour.
 */

const staged = new Map<string, Staged>();
const TTL = 60 * 60_000;

export async function stage(source: string): Promise<Staged> {
  const s = await inspectSource(source);
  staged.set(s.stagingId, s);
  setTimeout(() => { if (staged.delete(s.stagingId)) void discardStaged(s.stagingId); }, TTL).unref();
  return s;
}

export const getStaged = (id: string): Staged | undefined => staged.get(id);

/** The card was answered (installed): forget it; the files were moved into the library. */
export const takeStaged = (id: string): boolean => staged.delete(id);

export async function dropStaged(id: string): Promise<void> {
  staged.delete(id);
  await discardStaged(id);
}
