#!/usr/bin/env node
// Writes THIRD-PARTY-NOTICES.md: the license of everything the app ships that is not its own code
//.
//
//   node scripts/third-party-notices.mjs                 writes docs/open/THIRD-PARTY-NOTICES.md
//   node scripts/third-party-notices.mjs --out <file>    writes it elsewhere
//   node scripts/third-party-notices.mjs --check         fails when the file on disk is out of date
//
// What it covers:
//   1. every npm package installed for production (`pnpm licenses list --prod`), with its license file and NOTICE;
//      the bundler puts them into the app, and some (the motion libraries, three.js, Tone.js) also ship as files
//   2. what is not on npm but ships: Electron, the LGPL FFmpeg build, whisper.cpp and its model, the RNNoise model,
//      the fonts in resources/fonts, the interface sounds in resources/builtin-sfx
// Paths on this machine never go into the file. A package with no license file says so instead of guessing.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
// in this repository the drafts are in docs/open; the public tree (scripts/export-open.mjs) has them at its root
const outAt = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(ROOT, existsSync(join(ROOT, "docs/open")) ? "docs/open" : "", "THIRD-PARTY-NOTICES.md");
const check = args.includes("--check");

const LICENSE_FILE = /^(licen[cs]e|copying|ofl)([-._].*)?$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;
const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const filesIn = (dir, re) => (existsSync(dir) ? readdirSync(dir).filter((f) => re.test(f)).sort() : []);
const fence = (text) => { const ticks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${ticks}text\n${text}\n${ticks}`; };

// ---------------------------------------------------------------- 1. npm packages installed for production

/** @type {Record<string, Array<{ name: string; versions: string[]; paths: string[]; license: string; homepage?: string; author?: string }>>} */
const byLicense = JSON.parse(execFileSync("pnpm", ["licenses", "list", "--prod", "--json"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
const packages = Object.values(byLicense).flat().sort((a, b) => a.name.localeCompare(b.name));

function packageSection(p) {
  const dir = p.paths[0];
  const license = dir ? filesIn(dir, LICENSE_FILE)[0] : undefined;
  const notice = dir ? filesIn(dir, NOTICE_FILE)[0] : undefined;
  const lines = [`### ${p.name} ${p.versions.join(", ")}`, "", `License: ${p.license}${p.homepage ? ` · ${p.homepage}` : ""}`, ""];
  lines.push(license ? fence(read(join(dir, license))) : `(The package ships no license file; its package.json says ${p.license}.)`);
  if (notice) lines.push("", "NOTICE:", "", fence(read(join(dir, notice))));
  return lines.join("\n");
}

// ---------------------------------------------------------------- 2. shipped, not from npm

/** One component outside npm: its license files, read where they are kept in this checkout. */
function bundledSection(title, about, files) {
  const lines = [`### ${title}`, "", about, ""];
  const present = files.filter((f) => existsSync(f));
  if (!present.length) lines.push("(The license files are made by the build step named above and were not present when this file was written.)");
  for (const f of present) lines.push(`${basename(f)}:`, "", fence(read(f)), "");
  return lines.join("\n").trim();
}

const ffmpegDir = join(ROOT, "bin/ffmpeg-licenses");
const asrDir = join(ROOT, ".tmp/local-asr-package-resources/local-asr");
const fontsDir = join(ROOT, "resources/fonts");
const electronDir = join(ROOT, "node_modules/electron");
const electronVersion = existsSync(join(electronDir, "package.json")) ? JSON.parse(read(join(electronDir, "package.json"))).version : "";

const bundled = [
  bundledSection(`Electron ${electronVersion}`.trim(), "The desktop shell the app runs in (MIT). Chromium and the other components inside Electron list their licenses in LICENSES.chromium.html inside the app bundle.",
    [join(electronDir, "LICENSE")]),
  bundledSection("FFmpeg 7.1.1 (LGPL-2.1-or-later build)",
    "Built by scripts/build-ffmpeg-lgpl.sh without GPL or nonfree parts, linked statically with the libraries below. Source: https://ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz; the build script in this repository rebuilds the same binaries.",
    // BUILD.txt records the build machine's folders and is left out
    filesIn(ffmpegDir, /\.(txt|md)$/i).filter((f) => f !== "BUILD.txt").map((f) => join(ffmpegDir, f))),
  bundledSection("whisper.cpp and the Whisper large-v3-turbo model", "On-device speech recognition: the whisper-cli program (MIT, the ggml authors) and the model weights (MIT, OpenAI).",
    [join(asrDir, "WHISPER-CPP-LICENSE.txt"), join(asrDir, "MODEL-LICENSE.txt")]),
  bundledSection("RNNoise model (std.rnnn)",
    "The voice denoise model used through FFmpeg's arnndn filter: the standard model from Xiph RNNoise, as kept at https://github.com/richardpl/arnndn-models. That repository has no license file of its own; the model is RNNoise's, under RNNoise's BSD-3-Clause license.",
    [join(ROOT, "resources/models/LICENSE-rnnoise.txt")]),
  bundledSection("Fonts in resources/fonts", "SIL Open Font License 1.1, one file per font family.",
    filesIn(fontsDir, /^OFL-.*\.txt$/).map((f) => join(fontsDir, f))),
  bundledSection("Kenney Interface Sounds", "Built-in interface sound effects (CC0 1.0).",
    [join(ROOT, "resources/builtin-sfx/kenney-interface-v1/License.txt")]),
];

// ---------------------------------------------------------------- the file

const MOTION = ["lottie-web", "animejs", "vivus", "@mojs/core", "d3", "matter-js", "three-globe", "three", "tone"];
const text = [
  "# Third-party notices",
  "",
  "This application includes the software and assets listed below. Each keeps its own license, reproduced here.",
  "Generated by `node scripts/third-party-notices.mjs`; do not edit by hand.",
  "",
  `Also shipped as separate files for motion graphics and 3D (their licenses are in the npm section): ${MOTION.join(", ")}.`,
  "",
  "## Components not from npm",
  "",
  bundled.join("\n\n"),
  "",
  `## npm packages (${packages.length})`,
  "",
  packages.map(packageSection).join("\n\n"),
  "",
].join("\n");

if (text.includes(ROOT) || /\/Users\/[^/\s]+/.test(text)) throw new Error("a local path would go into the notices");

if (check) {
  const now = existsSync(outAt) ? readFileSync(outAt, "utf8") : "";
  if (now !== text) { console.error(`${relative(ROOT, outAt)} is out of date: run node scripts/third-party-notices.mjs`); process.exit(1); }
  console.log(`${relative(ROOT, outAt)} is up to date (${packages.length} npm packages)`);
} else {
  writeFileSync(outAt, text);
  console.log(`wrote ${relative(ROOT, outAt)}: ${packages.length} npm packages, ${bundled.length} other components`);
}
