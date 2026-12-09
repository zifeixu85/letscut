import type { Shape } from "../types.ts";
import type { remix as zh } from "../zh/remix.ts";

export const remix = {
  "settings.defaultsTitle": "What new remixes start with",
  "settings.defaultsHint": "New remix tasks start from these. You can still change each one at the “Direction” step.",
  "settings.platform": "Platform and aspect ratio",
  "settings.platformLabel": "Default platform",
  "settings.platformTip": (p: { name: string; hint: string }) => `${p.name}: ${p.hint}`,
  "settings.length": "Length of each video",
  "settings.lengthLabel": "Default length",
  "settings.seconds": (p: { n: number }) => `${p.n} s`,
  "settings.count": "Number of videos",
  "settings.similarity": "How different each video is",
  "settings.sim.veryDifferent": "Very different",
  "settings.sim.different": "Clearly different",
  "settings.sim.similar": "Similar is fine",
  "settings.simTip": (p: { pct: number }) => `Any two videos share at most ${p.pct}% of their shots`,
  "settings.samples": "Samples to review first",
  "settings.samplesLabel": "Number of samples",
  "settings.samplesN": (p: { n: number }) => `${p.n}`,
  "settings.mediaTitle": "Media and export",
  "settings.autoTag": "Tag shots with AI after media analysis",
  "settings.autoTagHint": "Your Codex or Claude on this Mac looks at each shot and decides whether it suits a hook, a selling point or proof. With many shots it takes a few minutes and uses some of your quota.",
  "settings.drafts": "Also create project files for other editors on export",
  "settings.draftsHint": "One new project per video; existing projects are not touched. You can still turn it off on the results page before exporting.",
  "settings.reveal": "Open the folder in Finder after export",
  "settings.revealHint": "Finished videos and the list go to the export location chosen under General › Export (Downloads by default).",
} satisfies Shape<typeof zh>;
