/**
 * The self-check every draft codec passes before drafts are written encrypted (jianying/codec.ts): encrypt a small
 * draft, decrypt it, compare. Loading a library proves neither step: 11.6 has silently returned nothing when it was
 * not initialized. Anything less than the same text means drafts are written plain.
 */

/**
 * A small draft, shaped like the real ones. The codec only encrypts JSON (anything else comes back as it went in), and
 * on 11.6 a JSON under about 40 bytes encrypts but will not decrypt, so a shorter probe would fail a working codec.
 */
const PROBE = JSON.stringify({ canvas_config: { width: 1920, height: 1080, ratio: "original" }, duration: 1_000_000, fps: 30, id: "aicut-codec-check", materials: { videos: [], audios: [], texts: [] }, new_version: "110.0.0", tracks: [], version: 360000 });

/** Does this codec really encrypt, and bring the same text back? */
export async function roundTrips(code: (mode: "enc" | "dec", input: Buffer | string) => Promise<Buffer>): Promise<boolean> {
  try {
    const sealed = await code("enc", PROBE);
    return sealed.subarray(0, 1).toString() !== "{" && (await code("dec", sealed)).toString("utf8") === PROBE;
  } catch {
    return false;
  }
}
