// Prepares the resources `pnpm package` bundles, so the app can be built on any Apple-silicon Mac:
// - bin/ffmpeg, bin/ffprobe  FFmpeg 7.1.1 LGPL (scripts/build-ffmpeg-lgpl.sh: no GPL / nonfree parts, H.264 / HEVC
//                  through VideoToolbox), with its licences in bin/ffmpeg-licenses; built once (~10 min) and cached
//                  in .aicut-dev/ffmpeg-lgpl, or taken from AICUT_FFMPEG_LGPL (a folder holding bin/ and LICENSES/)
// - the private build's own resources (private/scripts/prepare-private.mjs), when the checkout has them
// - bin/aicut-vision  on-device person cut-out, faces, tracking, sound classes, frame interpolation (system
//                  frameworks only, nothing to download)
// - local ASR      whisper.cpp + large-v3-turbo model; when missing, packaging continues without offline
//                  transcription and this script says how to add it
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { usePrivate } from "./edition-slots.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin");
const ASR = process.env.AICUT_WHISPER_DIR ?? join(ROOT, ".tmp/local-asr-package-resources/local-asr");
/** Windows: the same steps without what only a Mac can build (the FFmpeg script, the 剪映 bridge, aicut-vision) */
const WINDOWS = process.platform === "win32";
const exe = (name) => (WINDOWS ? `${name}.exe` : name);
mkdirSync(BIN, { recursive: true });

// FFmpeg: the LGPL build only (the npm FFmpeg packages download GPL + nonfree builds that must not ship)
const LGPL = process.env.AICUT_FFMPEG_LGPL ?? join(ROOT, ".aicut-dev/ffmpeg-lgpl");
if (!existsSync(join(LGPL, "bin", exe("ffmpeg"))) || !existsSync(join(LGPL, "bin", exe("ffprobe")))) {
  // the build script is for macOS; on Windows the LGPL build is made apart and pointed at
  if (WINDOWS) throw new Error(`没有 Windows 版 FFmpeg：把 LGPL 版放到 ${LGPL}（bin\\ffmpeg.exe、bin\\ffprobe.exe、LICENSES\\、BUILD.txt），或用 AICUT_FFMPEG_LGPL 指过去`);
  console.log(`… 编译 LGPL 版 FFmpeg 到 ${LGPL}（第一次约 10 分钟，之后用缓存）`);
  execFileSync("bash", [join(ROOT, "scripts/build-ffmpeg-lgpl.sh"), LGPL], { stdio: "inherit" });
}
for (const name of ["ffmpeg", "ffprobe"].map(exe)) {
  copyFileSync(join(LGPL, "bin", name), join(BIN, name));
  chmodSync(join(BIN, name), 0o755);
}
const licenses = join(BIN, "ffmpeg-licenses");
rmSync(licenses, { recursive: true, force: true });
cpSync(join(LGPL, "LICENSES"), licenses, { recursive: true });
copyFileSync(join(LGPL, "BUILD.txt"), join(licenses, "BUILD.txt"));
console.log(`✓ bin/ffmpeg + bin/ffprobe（${readFileSync(join(LGPL, "BUILD.txt"), "utf8").split("\n")[0]}）`);

// the private and the commercial build add their own step here (private/scripts/prepare-private.mjs); the open build
// and the build for other people have none: plain drafts only (src/jianying/edition/open.ts)
const PRIVATE_STEP = join(ROOT, "private/scripts/prepare-private.mjs");
if (usePrivate(ROOT) && existsSync(PRIVATE_STEP)) {
  const { preparePrivate } = await import(pathToFileURL(PRIVATE_STEP).href);
  preparePrivate({ root: ROOT, bin: BIN, windows: WINDOWS, share: process.env.AICUT_EDITION === "share" });
} else {
  console.log("· 这一版不带草稿编解码（只写明文工程文件）");
}

const visionBin = join(BIN, "aicut-vision");
if (WINDOWS) {
  console.log("· Windows 版不带 aicut-vision（抠像、人脸、跟踪、声音分类、补帧都靠 macOS 的系统框架）");
} else {
  execFileSync("xcrun", ["swiftc", "-O", "-parse-as-library", "-target", "arm64-apple-macos14.0", join(ROOT, "native/aicut-vision/main.swift"), "-o", visionBin], { stdio: "inherit" });
  console.log("✓ bin/aicut-vision（抠像、人脸、跟踪、声音分类、补帧）");
}

const recorderBin = join(BIN, "aicut-recorder");
if (WINDOWS) {
  console.log("· Windows 版不带 aicut-recorder（手动录屏靠 macOS 的 ScreenCaptureKit）");
} else {
  const dir = join(ROOT, "native/aicut-recorder");
  const sources = readdirSync(dir).filter((f) => f.endsWith(".swift")).map((f) => join(dir, f));
  execFileSync("xcrun", ["swiftc", "-O", "-parse-as-library", "-target", "arm64-apple-macos14.0", ...sources, "-o", recorderBin], { stdio: "inherit" });
  console.log("✓ bin/aicut-recorder（手动录屏：屏幕、摄像头、麦克风、光标和点击）");
}

if (!existsSync(join(ASR, exe("whisper-cli"))) || !existsSync(join(ASR, "ggml-large-v3-turbo-q5_0.bin"))) {
  mkdirSync(ASR, { recursive: true });
  writeFileSync(join(ASR, "README.txt"), [
    "离线转写组件（不在代码仓库里，约 555 MB）。放齐这两个文件后重新打包即可：",
    WINDOWS
      ? "  whisper-cli.exe                whisper.cpp v1.9.5 的 Windows x64 命令行（和它的 ggml*.dll 放在一起；cmake -B build && cmake --build build --config Release）"
      : "  whisper-cli                    whisper.cpp v1.9.5 的 macOS arm64 命令行（自行编译：cmake -B build && cmake --build build -j --config Release）",
    "  ggml-large-v3-turbo-q5_0.bin   https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    "两者均为 MIT 许可。缺少时应用照常运行，只是不能识别口播文字。",
    "",
  ].join("\n"));
  console.warn(`! 没有找到离线转写组件：${ASR}（见其中 README.txt），本次打包不含口播识别`);
}
