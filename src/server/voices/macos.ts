import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../process.ts";
import type { VoiceInfo, VoiceProvider } from "./types.ts";

/** Sound-effect voices of macOS, not meant for narration. */
const NOVELTY = new Set(["Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester", "Organ", "Pipe Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox", "Deranged", "Hysterical", "Fred", "Junior", "Ralph", "Kathy"]);
/** voices macOS names after a region code (`ar_001` = Arabic, all regions) */
const REGIONLESS: Record<string, string> = { ar_001: "ar" };

/** `say -v ?`; elsewhere there is no `say`, so no system voices (an empty list, not an error that hides every other voice) */
const sayList = async () => (process.platform === "darwin" ? (await run("/usr/bin/say", ["-v", "?"], { check: false })).stdout : "");

/** macOS speech voices for voiceover (设置 › 配音, 剪辑台, 混剪台): Chinese first, then English, best quality first. */
export async function listVoices(): Promise<Array<{ name: string; lang: string; sample: string }>> {
  const voices = (await sayList()).split("\n").map((line) => /^(.+?)\s{2,}([a-z]{2}_[A-Z]{2,3})\s+#\s*(.*)$/.exec(line)).filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ name: m[1]!.trim(), lang: m[2]!, sample: m[3]! }));
  const rank = (v: { name: string; lang: string }) => (v.lang.startsWith("zh") ? 0 : v.lang.startsWith("en") ? 1 : 2) * 10 + (/Premium/.test(v.name) ? 0 : /Enhanced/.test(v.name) ? 1 : 2);
  return voices.sort((a, b) => rank(a) - rank(b));
}

/** Parse `say -v ?`: "Name (Quality)   xx_YY    # sample". */
export function parseSayVoices(listing: string): VoiceInfo[] {
  return listing.split("\n").flatMap((line) => {
    const m = /^(.+?)\s{2,}([a-z]{2,3}_[A-Za-z0-9]+)\s+#\s*(.*)$/.exec(line);
    if (!m) return [];
    const name = m[1]!.trim();
    if (NOVELTY.has(name.replace(/\s*\(.*\)$/, ""))) return [];
    const raw = m[2]!;
    const locale = REGIONLESS[raw] ?? raw.replace("_", "-");
    const quality = /Premium/.test(name) ? "高品质" : /Enhanced/.test(name) ? "增强" : "标准";
    return [{ id: name, name, locale, provider: "macos" as const, tags: [quality] }];
  });
}

export const macosProvider: VoiceProvider = {
  id: "macos",
  name: "Mac 系统语音",
  vendor: "Apple",
  local: true,
  blurb: "离线、免费、即刻可用；音色偏朗读感。可在「系统设置 → 辅助功能 → 朗读内容」下载更多「高品质」声音。",
  async voices() {
    const rank = (v: VoiceInfo) => (v.tags.includes("高品质") ? 0 : v.tags.includes("增强") ? 1 : 2);
    return parseSayVoices(await sayList()).sort((a, b) => rank(a) - rank(b));
  },
  async synthesize(input, signal) {
    if (process.platform !== "darwin") throw new Error("这台电脑上没有 Mac 系统语音，请换一个配音声音");
    const dir = await mkdtemp(join(tmpdir(), "aicut-say-"));
    try {
      const out = join(dir, "voice.aiff");
      await run("/usr/bin/say", ["-v", input.voiceId, ...(input.rate ? ["-r", String(input.rate)] : []), "-o", out, "--", input.text], { signal, nice: true });
      return { data: await readFile(out), ext: "aiff" };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};
