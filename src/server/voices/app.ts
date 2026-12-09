import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FFMPEG } from "../media.ts";
import { run } from "../process.ts";
import { readSettings } from "../services.ts";
import { readWithToolkit, serviceOf, toolkitState } from "./toolkit.ts";
import type { VoiceProvider } from "./types.ts";
import { AppError } from "../base/app-error.ts";

/**
 * 我的声音 as a service of the voice hub: the cloned voices of the local voice toolkit (toolkit.ts), reading in the
 * service chosen in 设置 › 配音 (MiniMax or CosyVoice). Only cloned voices are offered here (the macOS voices are
 * their own service).
 */

export interface AppVoiceDeps {
  state: typeof toolkitState;
  read: typeof readWithToolkit;
  /** the service picked in 设置 › 配音 */
  wanted: () => Promise<string | undefined>;
}

const settingsService = async () => (await readSettings()).voiceProvider;

export function appVoice(deps: AppVoiceDeps = { state: toolkitState, read: readWithToolkit, wanted: settingsService }): VoiceProvider {
  return {
    id: "app",
    name: "我的声音（通用配音）",
    vendor: "本机配音工具",
    local: false,
    blurb: "用你自己复刻的声音配音（本机配音工具，MiniMax / CosyVoice，按分钟计费，约 0.1–0.25 元/分钟）。说中文最自然；外语里英语、日语、韩语效果最好，阿拉伯语等小语种请先试听。",
    async status() {
      const s = await deps.state();
      return s.voices.length && s.key ? { ready: true } : { ready: false, detail: s.detail ?? "还没有复刻的声音，到 设置 › 配音 里设置" };
    },
    async voices() {
      const s = await deps.state();
      return (s.key ? s.voices : []).map((v) => ({
        id: v.id, name: v.name, locale: "multi", provider: "app" as const, cloned: true,
        tags: v.providers.slice(0, 1).map((p) => `${p.label}${p.perMinute ? ` · 约 ${p.perMinute} 元/分钟` : ""}`),
      }));
    },
    async synthesize(input, signal) {
      const voice = (await deps.state()).voices.find((v) => v.id === input.voiceId);
      if (!voice) throw new AppError("voices.server.noVoice", { id: input.voiceId }, { status: 404 });
      const dir = await mkdtemp(join(tmpdir(), "aicut-own-voice-"));
      try {
        // the toolkit is given a .wav name, as it always was
        const raw = join(dir, "line.src.wav");
        const service = serviceOf(voice, await deps.wanted());
        const { costYuan, standIn } = await deps.read({ text: input.text, profile: voice.id.replace(/^clone:/, ""), service, out: raw, signal });
        const wav = join(dir, "line.wav");
        await run(FFMPEG, ["-y", "-v", "error", "-i", raw, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", wav], { signal, nice: true });
        return { data: await readFile(wav), ext: "wav", ...(costYuan ? { costYuan, service } : {}), ...(standIn ? { standIn } : {}) };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
