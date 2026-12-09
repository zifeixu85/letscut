import { readFile } from "node:fs/promises";
import { EDITION } from "../core/edition/index.ts";
import * as own from "@aicut/edition-jianying";
import * as open from "./edition/open.ts";

export { roundTrips } from "./codec-check.ts";

/**
 * The one way in and out of encrypted drafts. Everything that reads or writes a draft's JSON goes through here
 * (jianying/draft.ts, server/storage.ts, workbenches/localize), never to a codec directly.
 *
 * Two builds (core/edition): the private and the commercial one read and write 剪映's encrypted drafts through a bridge
 * of their own (the edition slot `@aicut/edition-jianying`, scripts/edition-slots.mjs); the build for other people and the
 * open-source code have ./edition/open.ts, which writes
 * plain drafts only (the editor converts them when it opens them) and says so when it meets an encrypted one.
 */
export interface DraftCodec {
  /** "native": encrypted drafts can be read and written here; "none": plain drafts only */
  kind: "native" | "none";
  /** usable right now (the native bridge self-checks once: codec-check.ts) */
  available(): Promise<boolean>;
  run(mode: "enc" | "dec", input: Buffer | string): Promise<Buffer>;
  /** what to say when an encrypted draft cannot be read here */
  cannotRead: string;
}

const codec: DraftCodec = EDITION === "share" ? open.CODEC : own.CODEC;

/** Which codec this build has. */
export const codecKind: DraftCodec["kind"] = codec.kind;

/** What to say about an encrypted draft this build cannot read right now. */
export const CANNOT_READ: string = codec.cannotRead;

/** An encrypted draft this build cannot read: its message is the sentence to show. */
export class EncryptedDraftError extends Error {}

/** Can drafts be read and written encrypted here right now? */
export function codecAvailable(): Promise<boolean> {
  return codec.available();
}

export const encryptDraftJson = async (json: string): Promise<Buffer> => codec.run("enc", json);

/** Read a draft JSON file whether it is plaintext or encrypted. */
export async function readDraftJson(path: string): Promise<unknown> {
  const raw = await readFile(path);
  if (raw.subarray(0, 1).toString() === "{") return JSON.parse(raw.toString("utf8"));
  if (!(await codecAvailable())) throw new EncryptedDraftError(codec.cannotRead);
  return JSON.parse((await codec.run("dec", raw)).toString("utf8"));
}
