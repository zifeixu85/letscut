import * as Tone from "tone";
import { audioRenderBudgetMs } from "../../core/render-budget.ts";

/**
 * `?surface=audio`: offline audio renderer for AI-written Tone.js programs. The export process (offscreen
 * Electron) calls `window.__aicutAudio.render(code, seconds)`, then reads the 16-bit WAV back in chunks.
 */

interface AudioHook {
  /** `timeoutMs` defaults to the budget for `seconds` (the server waits a little longer than that) */
  render: (code: string, seconds: number, timeoutMs?: number) => Promise<{ ok: true; bytes: number; peak: number } | { ok: false; error: string }>;
  /** base64 of bytes [from, from + size) of the last render */
  chunk: (from: number, size: number) => string;
}

declare global {
  interface Window { __aicutAudio?: AudioHook }
}

const RATE = 44_100;

function wav(channels: Float32Array[]): Uint8Array {
  const frames = channels[0]!.length;
  const n = channels.length;
  const out = new DataView(new ArrayBuffer(44 + frames * n * 2));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); out.setUint32(4, 36 + frames * n * 2, true); text(8, "WAVE");
  text(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, n, true);
  out.setUint32(24, RATE, true); out.setUint32(28, RATE * n * 2, true); out.setUint16(32, n * 2, true); out.setUint16(34, 16, true);
  text(36, "data"); out.setUint32(40, frames * n * 2, true);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < n; c++) {
      const v = Math.max(-1, Math.min(1, channels[c]![i]!));
      out.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      at += 2;
    }
  }
  return new Uint8Array(out.buffer);
}

let last: Uint8Array = new Uint8Array(0);

window.__aicutAudio = {
  render: async (code, seconds, timeoutMs = audioRenderBudgetMs(seconds)) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // the program is the body of an async function receiving Tone and { duration }; it schedules on the
      // transport (Tone.getTransport()) and connects instruments to the destination
      const program = new Function("Tone", "opts", `"use strict"; return (async () => {\n${code}\n})();`) as (tone: typeof Tone, opts: { duration: number }) => Promise<void>;
      const rendered = await Promise.race([
        Tone.Offline(async () => { await program(Tone, { duration: seconds }); }, seconds, 2, RATE),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${seconds} 秒的声音渲染超过 ${Math.round(timeoutMs / 1000)} 秒，请简化程序（少用几层混响 / 声部），或分段生成后用 loop 铺满`)), timeoutMs);
        }),
      ]);
      const buffer = rendered.get();
      if (!buffer) throw new Error("没有生成任何声音");
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
      let peak = 0;
      for (const ch of channels) for (let i = 0; i < ch.length; i += 7) peak = Math.max(peak, Math.abs(ch[i]!));
      last = wav(channels);
      return { ok: true, bytes: last.length, peak };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
    } finally {
      clearTimeout(timer);
    }
  },
  chunk: (from, size) => {
    const part = last.subarray(from, from + size);
    let s = "";
    for (let i = 0; i < part.length; i += 0x8000) s += String.fromCharCode(...part.subarray(i, i + 0x8000));
    return btoa(s);
  },
};
