import type { Shape } from "../types.ts";
import type { look as zh } from "../zh/look.ts";

export const look = {
  title: "Appearance",
  theme: "Theme",
  dark: "Dark",
  light: "Light",
  system: "Match system",
  accent: "Accent color",
  accentEach: "Each workbench its own",
  accentOne: "One for all",
  accentHint: "Primary buttons and selected items use this color. The AI's violet and the success, warning and danger colors stay as they are.",
  accentUse: "Use",
  accentUseLabel: "The color for everything",
  accentOf: (p: { name: string }) => `${p.name} color`,
  "color.tangerine": "Tangerine",
  "color.cobalt": "Cobalt",
  "color.teal": "Teal",
  "color.olive": "Olive",
  "color.rose": "Rose",
  language: "Language",
  langSystem: "Match system",
  langHint: "The page reloads after you switch.",
} satisfies Shape<typeof zh>;
