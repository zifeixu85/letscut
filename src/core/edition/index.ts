import * as built from "@aicut/edition-core";
import * as open from "./open.ts";
import type { EngineTexts, GoldenSet } from "./types.ts";

/**
 * Which build this is. The private build ("private") may pay cloud features with the platform; the build for
 * other people ("share") never knows the platform and uses the user's own keys only (docs/keys.md).
 *
 * `built` is the edition slot (scripts/edition-slots.mjs): the private build's own file in the private checkout, open.ts
 * in the public one and in the share package (scripts/share-edition.mjs), so the platform address and the voice toolkit's
 * folders are not in those at all. AICUT_EDITION=share does the same at run time for
 * tests and the clean-room check, without a separate bundle. Server side only: the editor asks GET /api/edition.
 */

export type Edition = "private" | "share";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const shareRun = env.AICUT_EDITION === "share";

export const EDITION: Edition = shareRun ? "share" : built.EDITION_NAME;

/** The platform address this build may use; null in the share build. */
export const DEFAULT_PLATFORM_URL: string | null = EDITION === "share" ? null : built.DEFAULT_PLATFORM_URL;

export const VOICE_TOOLKIT = EDITION === "share" ? null : built.VOICE_TOOLKIT;

/** The fixed texts of the 16:9 「现场手记」 engine: the private build's own series, a made-up channel elsewhere. */
export const FIELDNOTES_ENGINE: EngineTexts = EDITION === "share" ? open.FIELDNOTES_ENGINE : built.FIELDNOTES_ENGINE;

/** The parity check's golden samples: the private build's own series, none elsewhere. */
export const GOLDEN: GoldenSet = EDITION === "share" ? open.GOLDEN : built.GOLDEN;
