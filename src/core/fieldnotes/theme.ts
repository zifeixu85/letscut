import type { Theme } from "../visuals/themes.ts";
import { STYLE_ID } from "./templates.ts";

/**
 * The 「现场手记」 look as a theme of the shared chart / card templates (core/visuals/themes.ts), so a bar chart
 * or a title card added to a 现场手记 video matches its scenes: warm paper card, ink outline, signal orange.
 */
export const FIELDNOTES_THEME: Theme = {
  id: STYLE_ID,
  panel: "#FBF9F4",
  border: "{u3} solid #17181B",
  radius: 22,
  shadow: "0 {u18} {u40} rgba(60,45,25,0.10)",
  text: "#17181B",
  sub: "#4A463F",
  accent: "#FF5A1F",
  accent2: "#2B4C7E",
  muted: "#E7E0D2",
  grid: "rgba(23,24,27,0.08)",
  font: '"PingFang SC", "Hiragino Sans GB", sans-serif',
  display: '"PingFang SC", "Hiragino Sans GB", sans-serif',
  num: 'Menlo, "PingFang SC", monospace',
  titleWeight: 700,
  enter: "rise",
  ease: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  backdrop: "rgba(242,238,229,0.55)",
  texture: "paper",
};
