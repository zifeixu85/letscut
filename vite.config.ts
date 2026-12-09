import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { PRODUCT } from "./src/core/product.ts";
// @ts-expect-error a plain .mjs script without types
import { writeModuleLists } from "./scripts/workbench-modules.mjs";
// @ts-expect-error a plain .mjs script without types
import { editionSlotsPlugin } from "./scripts/edition-slots.mjs";

/** the edition slots (scripts/edition-slots.mjs): private/ when the checkout has it, the open files otherwise */
const editionSlots = editionSlotsPlugin(fileURLToPath(new URL(".", import.meta.url)));

/**
 * The workbench modules this build includes (AICUT_WORKBENCHES, default all): their lists are written before the page
 * is built or served, so a module left out is not bundled. Not in tests.
 */
const workbenchModules = { name: "aicut-workbench-modules", buildStart() { if (!process.env.VITEST) writeModuleLists(); } };

/** Set the initial browser title before any page script runs. */
const productTitle = {
  name: "aicut-product-title",
  transformIndexHtml: {
    order: "pre",
    handler(html: string) {
      const name = PRODUCT.name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      return html.replaceAll("%PRODUCT_NAME%", () => name);
    },
  },
};

/**
 * Test files that start a child process (ffmpeg, Electron, Blender, whisper, esbuild, a stub agent script…). They run
 * after the rest, at most two files at a time; the quick group starts none (tests/arch-setup-unit.ts fails a quick test
 * that does, and says to add it here). Measured 2026-11-13 by logging every process each test file starts.
 * Owner: 服务端底座与约束.
 */
const HEAVY_TESTS = [
  // records a small web deck in an offscreen Electron window and encodes it with ffmpeg (the recording base)
  "recording-render",
  // a stand-in screen recorder (node) and FFmpeg: start, pause, stop, import into a project (manual screen recording)
  "recording-screen",
  // starts a stand-in Codex that goes quiet and is ended by the quiet watch (2026-11-13)
  "structured-quiet",
  // renders with ffmpeg: the half-written file of an export (2026-11-13)
  "render-part",
  // renders with ffmpeg: a cut in speech dips to silence at the seam (src/core/seams.ts)
  "render-seam-fades",
  // starts a stand-in server and its processes, stops it with SIGTERM (2026-11-13)
  "process-shutdown",
  // starts a stand-in server with a slow stand-in AI, stops it mid-turn with SIGTERM (2026-11-13)
  "chat-shutdown",
  // starts a stand-in server, kills it with SIGKILL and stops what it left at the next start (2026-11-13)
  "process-leftovers",
  // real FFmpeg: card thumbnails of pictures and videos, asked for several times at once (2026-11-13)
  "media-poster",
  // runs resolveBinary in a child (tsx): tests never look for the user's own Codex / Claude (2026-11-13)
  "agent-lookup",
  // ps and a stand-in holder process: one server per data folder (2026-11-16)
  "data-lock",
  // two real servers (tsx) on one data folder (2026-11-16)
  "data-lock-server",
  // writes a 剪映 draft (the codec check may start a helper): drafts written whole, then moved in (2026-11-13)
  "jianying-draft-atomic",
  // ffmpeg / Electron renders, the first list (timed)
  "motion-vibe-shot", "storyboard-view-e2e", "storyboard-film", "generate", "motion-render", "storyboard-flow",
  "motion-shot", "motion-unpainted", "progress-bar", "private/workbenches/localize/tests/localize.test.ts", "clip-disabled", "voices", "music",
  "talking-platform", "tool-fixes", "talking-request", "skills", "private/workbenches/localize/tests/localize-costs.test.ts", "renderer-exit",
  "generate-storyboard", "private/workbenches/clips/tests/blur-fill.test.ts", "talking-task", "private/workbenches/remix/tests/remix.test.ts", "generate-extend", "readings", "jianying-blur",
  "motion-sound",
  // ffmpeg / ffprobe / whisper / the 剪映 codec / the vision helper (2026-11-13: brand-tools, jianying-cloud and
  // sound-online timed out in the quick group)
  "brand-tools", "jianying-cloud", "sound-online", "cover-suggest", "checkup-selfcheck", "checkup", "backdrop-dim",
  "brand-reference", "canvas-generate", "canvas-use", "canvas-tools", "cover-export", "editor", "relisten",
  "enhance-length", "generate-take-back", "generate-voice", "voice-from-cache", "speech-spans", "dev-voice-guard",
  "jianying-codec", "model-download", "audio-role",
  // a real browser over the app (前端规范与共享层, 2026-11-13)
  "ui-stale-e2e", "ui-radio-keys-e2e",
  // opens the home page, the editor and settings in Chrome and counts the scale values (the scale ratchet)
  "ui-scale-e2e",
  // the editor's panels in Chrome: rounded corners, gaps between neighbours, panels that scroll
  "ui-panels-e2e",
  // esbuild, stub agent scripts (Codex / Claude / the fake AI), Blender's version probe, echo (the Keychain is never
  // run in tests: AICUT_KEYCHAIN=none, tests/arch-setup-all.ts)
  "edition-codec", "claude-turn-cost", "dev-ai", "dev-ai-installed", "dev-paid", "agent-models",
  "agent-effort", "codex-flags", "motion-effort", "canvas-usage", "private/workbenches/package/tests/package-usage.test.ts", "arch-base-pool",
  // a program that fails on purpose (sh), to see what people and the log get
  "app-error",
  // programs that print a lot on purpose, to see what run() keeps
  "run-output",
  // a test that lives elsewhere is named by its path (the pro workbenches' tests are in private/workbenches/<id>/tests)
].map((name) => (name.includes("/") ? name : `tests/${name}.test.ts`));

const SERVER = `http://127.0.0.1:${process.env.AICUT_PORT ?? 4719}`;

/**
 * How many test files of the quick group run at once: 6 unless AICUT_TEST_WORKERS says otherwise (2026-11-13).
 * Three or four sessions usually test on this Mac at the same time; with Vitest's default (cores − 1 = 14 each) they
 * fought over the CPU, everyone was slow and tests timed out for no fault of their own. Alone on the Mac (the full
 * check before installing) raise it: AICUT_TEST_WORKERS=12 pnpm check.
 */
const QUICK_WORKERS = Math.max(1, Number.parseInt(process.env.AICUT_TEST_WORKERS ?? "", 10) || 6);

export default defineConfig({
  root: "src/web",
  plugins: [editionSlots, workbenchModules, productTitle, react()],
  // parallel work: each session builds and serves on its own (AICUT_WEB_OUT, AICUT_WEB_PORT)
  build: { outDir: process.env.AICUT_WEB_OUT ?? "../../dist/web", emptyOutDir: true },
  server: {
    port: Number(process.env.AICUT_WEB_PORT ?? 5317),
    strictPort: true,
    proxy: {
      "/api": SERVER,
      "/media": SERVER,
      "/ws": { target: SERVER.replace("http", "ws"), ws: true },
    },
  },
  test: {
    root: ".",
    // two groups, one command (pnpm check): the quick ones in parallel first, then the ones that start ffmpeg /
    // Electron at most two at a time, so they do not fight over the CPU and time out under load (2026-11-13)
    projects: [
      // arch-snapshot: the architecture tests' read of src/ is done once per run, not once per arch test file
      { extends: true, test: { name: "unit", include: ["tests/**/*.test.ts", "private/workbenches/*/tests/**/*.test.ts"], exclude: HEAVY_TESTS, maxWorkers: QUICK_WORKERS, setupFiles: ["tests/arch-setup-all.ts", "tests/arch-setup-unit.ts", "tests/edition-setup.ts"], globalSetup: ["tests/arch-snapshot.ts"] } },
      // two lanes: motion-vibe-shot alone takes ~160 s rendering on one core; the rest go through the other lane one by one
      { extends: true, test: { name: "heavy", include: HEAVY_TESTS, maxWorkers: 2, setupFiles: ["tests/arch-setup-all.ts", "tests/edition-setup.ts"], sequence: { groupOrder: 1 } } },
      // the private and the commercial edition as it really is (private/, left out of the public repository): no test edition
      { extends: true, test: { name: "private", include: ["private/tests/**/*.test.ts"], maxWorkers: 2, setupFiles: ["tests/arch-setup-all.ts"], sequence: { groupOrder: 2 } } },
    ],
  },
} as never);
