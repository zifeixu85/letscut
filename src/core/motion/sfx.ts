/**
 * 音效（第三轮：音效要密、要卡点）。两类来源，都能随软件发：
 * - 内置的 Kenney Interface Sounds（CC0）：点击、确认、切换、开合；
 * - 用 Tone.js 本机合成的：呼啸、低沉一击、嘀嗒、打字、铃音、上扬、闪烁。
 *
 * 放在哪：写页面的 AI 给出语义音效（打字、数字跳动、重点句）；再按量出来的画面事件自动补（构图大变 → 呼啸，
 * 新的字出现 → 轻点）。同一时刻只放一个，间隔不小于 0.12 秒，每分钟 10–50 个。
 */

export type SfxId = "click" | "tap" | "confirm" | "done" | "switch" | "open" | "close" | "error" | "whoosh" | "whoosh-long" | "thud" | "tick" | "type" | "chime" | "riser" | "shimmer";

export interface SfxInfo {
  id: SfxId;
  name: string;
  /** 什么时候用 */
  use: string;
  /** Kenney 的文件（相对内置音效目录），没有就是本机合成 */
  kenney?: string;
  /** 默认音量（dB） */
  gain: number;
}

export const SFX: SfxInfo[] = [
  { id: "click", name: "极短点击", use: "小元素出现、指针点下", kenney: "Audio/click_005.ogg", gain: -10 },
  { id: "tap", name: "轻点", use: "一行字出现、标签落定", kenney: "Audio/click_001.ogg", gain: -12 },
  { id: "confirm", name: "确认", use: "答案揭晓、对的那一项亮起", kenney: "Audio/confirmation_001.ogg", gain: -10 },
  { id: "done", name: "完成", use: "一段讲完、结论落定", kenney: "Audio/confirmation_003.ogg", gain: -10 },
  { id: "switch", name: "切换", use: "状态切换、开关拨动", kenney: "Audio/switch_001.ogg", gain: -11 },
  { id: "open", name: "展开", use: "面板、卡片打开", kenney: "Audio/open_001.ogg", gain: -11 },
  { id: "close", name: "收起", use: "面板收起、元素退场", kenney: "Audio/close_001.ogg", gain: -12 },
  { id: "error", name: "错误", use: "错的那一项、反例", kenney: "Audio/error_001.ogg", gain: -12 },
  { id: "whoosh", name: "呼啸", use: "镜头移动、转场、物件飞入", gain: -8 },
  { id: "whoosh-long", name: "长呼啸", use: "大的转场、钻进一个物件", gain: -8 },
  { id: "thud", name: "低沉一击", use: "重点句、大字砸下", gain: -6 },
  { id: "tick", name: "嘀嗒", use: "数字跳动、计数、时钟", gain: -14 },
  { id: "type", name: "打字", use: "打字、代码逐字出现", gain: -12 },
  { id: "chime", name: "铃音", use: "发现、灵光一现", gain: -12 },
  { id: "riser", name: "上扬", use: "高潮前的铺垫（1.5 秒，结束在重点上）", gain: -12 },
  { id: "shimmer", name: "闪烁", use: "光点、星星、细小的闪光", gain: -16 },
];

export const sfxInfo = (id: string): SfxInfo | undefined => SFX.find((s) => s.id === id);

/** 合成音效的 Tone.js 程序（离线渲染一次就缓存成 WAV）；返回 [程序, 秒数] */
export function sfxProgram(id: SfxId): [string, number] | null {
  switch (id) {
    case "whoosh":
    case "whoosh-long": {
      const d = id === "whoosh" ? 0.55 : 1.1;
      return [`const n = new Tone.Noise("pink"); const f = new Tone.Filter({ type: "bandpass", Q: 1.4, frequency: 300 }); const g = new Tone.Gain(0).toDestination();
n.connect(f); f.connect(g); n.start(0); n.stop(${d});
f.frequency.setValueAtTime(250, 0); f.frequency.exponentialRampToValueAtTime(3800, ${d * 0.6}); f.frequency.exponentialRampToValueAtTime(900, ${d});
g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(0.9, ${d * 0.55}); g.gain.linearRampToValueAtTime(0, ${d});`, d + 0.05];
    }
    case "thud":
      return [`const k = new Tone.MembraneSynth({ pitchDecay: 0.08, octaves: 4, envelope: { attack: 0.001, decay: 0.7, sustain: 0, release: 0.2 } }).toDestination();
const v = new Tone.Reverb({ decay: 1.6, wet: 0.25 }).toDestination(); await v.generate(); k.connect(v);
k.triggerAttackRelease("A0", 0.5, 0.01, 1);
const n = new Tone.NoiseSynth({ noise: { type: "brown" }, envelope: { attack: 0.001, decay: 0.25, sustain: 0 } }); const lp = new Tone.Filter(400, "lowpass").toDestination(); n.connect(lp); n.volume.value = -8; n.triggerAttackRelease(0.2, 0.01);`, 1.2];
    case "tick":
      return [`const s = new Tone.MetalSynth({ envelope: { attack: 0.001, decay: 0.03, release: 0.01 }, harmonicity: 3.1, modulationIndex: 16, resonance: 3200, octaves: 0.5 }).toDestination(); s.volume.value = -6; s.triggerAttackRelease(2000, 0.02, 0.005, 0.7);`, 0.12];
    case "type": {
      // 一串打字：8 下，间隔略有不同（固定）
      const at = [0, 0.07, 0.15, 0.21, 0.3, 0.36, 0.45, 0.52];
      return [`const s = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.018, sustain: 0 } }); const f = new Tone.Filter({ type: "bandpass", frequency: 3200, Q: 0.8 }).toDestination(); s.connect(f);
${JSON.stringify(at)}.forEach((t, i) => s.triggerAttackRelease(0.015, t + 0.005, i % 3 === 0 ? 0.9 : 0.6));`, 0.62];
    }
    case "chime":
      return [`const s = new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 6, envelope: { attack: 0.002, decay: 1.4, sustain: 0, release: 0.8 }, modulationEnvelope: { attack: 0.002, decay: 0.4, sustain: 0 } });
const v = new Tone.Reverb({ decay: 2.8, wet: 0.35 }); await v.generate(); s.connect(v); v.toDestination(); s.toDestination(); s.volume.value = -6;
s.triggerAttackRelease("E6", 1.2, 0.01, 0.6); s.triggerAttackRelease("B6", 1, 0.09, 0.4);`, 2];
    case "riser":
      return [`const n = new Tone.Noise("white"); const f = new Tone.Filter({ type: "bandpass", Q: 2, frequency: 400 }); const g = new Tone.Gain(0).toDestination(); n.connect(f); f.connect(g);
const o = new Tone.Oscillator(220, "sawtooth"); const og = new Tone.Gain(0).toDestination(); o.connect(og);
n.start(0); n.stop(1.5); o.start(0); o.stop(1.5);
f.frequency.setValueAtTime(400, 0); f.frequency.exponentialRampToValueAtTime(6000, 1.5); g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(0.5, 1.45); g.gain.linearRampToValueAtTime(0, 1.5);
o.frequency.setValueAtTime(220, 0); o.frequency.exponentialRampToValueAtTime(880, 1.5); og.gain.setValueAtTime(0, 0); og.gain.linearRampToValueAtTime(0.06, 1.45); og.gain.linearRampToValueAtTime(0, 1.5);`, 1.55];
    case "shimmer":
      return [`const s = new Tone.PolySynth(Tone.Synth, { oscillator: { type: "sine" }, envelope: { attack: 0.005, decay: 0.5, sustain: 0, release: 0.4 } });
const v = new Tone.Reverb({ decay: 2.2, wet: 0.5 }); await v.generate(); s.connect(v); v.toDestination(); s.volume.value = -10;
["C7", "G7", "E7", "B7"].forEach((n, i) => s.triggerAttackRelease(n, 0.3, 0.01 + i * 0.05, 0.4));`, 1.2];
    default:
      return null;
  }
}

export interface SfxEvent {
  at: number;
  id: SfxId;
  /** 为什么放（给人看） */
  why: string;
  gain?: number;
  /** 页面自己报的、和画面同一套公式算出来的：就在这一帧响，不挪到拍子上 */
  exact?: boolean;
}

export interface MeasuredFrame {
  t: number;
  texts: Array<{ text: string; caption?: boolean }>;
  change: number;
  moved: number;
}

/**
 * 按量出来的画面事件补音效：构图大变（和上一刻比一大半像素变了）→ 呼啸；新的字出现 → 轻点。
 * semantic 是写页面的 AI 给的（优先，同一时刻不重复放）。
 */
export function placeSfx(frames: MeasuredFrame[], semantic: SfxEvent[], seconds: number): SfxEvent[] {
  const out: SfxEvent[] = semantic.filter((e) => e.at >= 0 && e.at < seconds && sfxInfo(e.id)).map((e) => ({ ...e }));
  const near = (t: number, gap = 0.25) => out.some((e) => Math.abs(e.at - t) < gap);
  const seenText = new Set<string>();
  for (let i = 1; i < frames.length; i++) {
    const f = frames[i]!;
    // 镜头移动、转场：呼啸提前一点，正好在变化的中间
    if (f.moved > 0.35 && !near(f.t, 0.6)) out.push({ at: Math.max(0, f.t - 0.3), id: f.moved > 0.6 ? "whoosh-long" : "whoosh", why: `画面大变（${Math.round(f.moved * 100)}% 的像素变了）` });
    for (const x of f.texts) {
      if (x.caption || !x.text.trim()) continue;
      const key = x.text.trim();
      if (seenText.has(key)) continue;
      seenText.add(key);
      if (i > 0 && !near(f.t)) out.push({ at: f.t, id: "tap", why: `出现「${key.slice(0, 10)}」` });
    }
  }
  // 太挤的去掉：间隔不小于 0.12 秒，先来的留下
  out.sort((a, b) => a.at - b.at);
  const kept: SfxEvent[] = [];
  for (const e of out) if (!kept.length || e.at - kept[kept.length - 1]!.at >= 0.12) kept.push(e);
  return kept;
}

/** 每分钟几个音效 */
export const sfxPerMinute = (events: SfxEvent[], seconds: number): number => (seconds > 0 ? (events.length * 60) / seconds : 0);
export const SFX_DENSITY = { min: 10, max: 60 };
