import type { Shape } from "../types.ts";
import type { packaging as zh } from "../zh/packaging.ts";

export const packaging = {
  "settings.captionsTitle": "When the video already has subtitles",
  "settings.captionsHint": "When it analyzes a video, the AI checks for subtitles burned into the picture. Two layers of subtitles look odd, so our captions are turned off by default (only hidden; you can turn them back on in the plan any time).",
  "settings.captionsLabel": "When subtitles already exist",
  "settings.captionsHide": "Turn off our captions automatically",
  "settings.captionsHideTip": "Turn off automatically: if the analysis finds subtitles in the picture, our caption track is hidden",
  "settings.captionsKeep": "Keep them, I’ll decide in the plan",
  "settings.captionsKeepTip": "Keep: the caption track is left alone, and you decide under “Captions” in the plan",
  "settings.styleTitle": "Default packaging style",
  "settings.styleHint": "New plans start with this style; you can change it any time at the “Style” step. With “AI pick”, the style is chosen from the video’s content.",
  "settings.style": "Style",
  "settings.styleLabel": "Default packaging style",
  "settings.styleAuto": "AI pick",
  "settings.styleOption": (p: { name: string; hint: string }) => `${p.name}: ${p.hint}`,
} satisfies Shape<typeof zh>;
