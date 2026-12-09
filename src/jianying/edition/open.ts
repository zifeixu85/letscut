import type { DraftCodec } from "../codec.ts";

/**
 * The draft codec of the build for other people and of the open-source code: none. Drafts are written as plain JSON,
 * which the editor opens and keeps as it likes; plain drafts and drafts with our own copy of the project
 * (aicut-project.json) open again. An encrypted draft is said to be one, never a crash. The default of the edition
 * slot `@aicut/edition-jianying` (scripts/edition-slots.mjs); AICUT_EDITION=share picks it at run time as well.
 */
export const CODEC: DraftCodec = {
  kind: "none",
  available: async () => false,
  run: async () => { throw new Error("这个版本不读写加密的工程文件"); },
  cannotRead: "这个草稿已被加密，这个版本打不开。",
};
