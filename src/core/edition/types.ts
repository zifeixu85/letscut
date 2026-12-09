/**
 * The shapes each edition fills (the private build's own file, open.ts for the open one and the build for other
 * people). Content that is somebody's own is in the private file only; open.ts has made-up samples.
 */

/**
 * What the 16:9 「现场手记」 engine writes into its layouts whatever the storyboard says (src/core/fieldnotes/storyboard.ts):
 * the opener, the table of contents guide, the chart source line, the ending and the voice orb.
 */
export interface EngineTexts {
  opener: { tag: string; title: string[]; sub: string; pills: string[]; words: string[]; cta: string; ctaSub: string };
  toc: { guideTags: Array<{ label: string; hot: boolean; chapters: number[] }> };
  bars: { source: string };
  end: { title: string; keysLabel: string; cta: string; keys: string[] };
  orb: { name: string; note: string };
  /** the engine's folder as the AI tools describe it: its name, an example path, and the audio/ subfolder that holds
   *  the cleaned narration when there is one */
  folder: { name: string; example: string; cleanAudio: string };
}

/**
 * A finished video made outside the editor, for the parity check (src/server/parity/golden.ts). Paths are relative to
 * the golden folder unless they start with "/" or "~/".
 *
 * - `engine16x9`: a 16:9 engine folder (timeline.json, player/data.js and the engine's pages)
 * - `shots`: a short built shot by shot in the editor (state.json, timeline.json, .captions.json; the shots' pages
 *   are read from the project in `projects`)
 */
export interface GoldenSampleDef {
  id: string;
  kind: "engine16x9" | "shots";
  name: string;
  note: string;
  /** the sample's folder */
  dir: string;
  /** the finished video */
  video: string;
  /** engine16x9: the stretch that counts, in seconds (default the first 180) */
  range?: { from: number; to: number };
  /** engine16x9: a text file holding the path of the music bed */
  musicNote?: string;
  /** shots: the projects folder the short was made in (default: this app's projects folder) */
  projects?: string;
}

export interface GoldenSet {
  /** the golden folder ("~/" is the home folder); AICUT_GOLDEN_DIR overrides it */
  root: string;
  samples: GoldenSampleDef[];
}
