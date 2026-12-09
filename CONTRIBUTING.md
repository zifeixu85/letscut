# Contributing to Letscut

Thanks for helping. Letscut is a desktop video editor for macOS on Apple silicon: you talk to an AI partner, and every step it takes lands on a timeline you can see, change and undo. This guide covers how to set it up, the rules the code keeps, and how to send a change.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go to [SECURITY.md](SECURITY.md), not to public issues.

## Sign your commits (DCO)

Contributions are accepted under the [Developer Certificate of Origin](https://developercertificate.org/) (DCO) 1.1. There is no CLA to sign. Add a `Signed-off-by` line to every commit to say you wrote the change, or otherwise have the right to submit it under this project's license:

```bash
git commit -s -m "fix: keep the playhead on the cut after undo"
```

The line must carry your real name and an email address you can be reached at (a GitHub `noreply` address is fine). A check on each pull request refuses commits without it; to sign commits you already made, run `git rebase --signoff main` and push again.

The full text of the DCO:

```text
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

Code you contribute is licensed under the [Apache License 2.0](LICENSE), like the rest of the project. Skills you contribute may be MIT or Apache-2.0; say which in the skill's folder.

## Set up

You need:

- a Mac with Apple silicon, macOS 13.3 or later
- Node.js 24 or later, and pnpm
- FFmpeg. Any one of these works, and the app picks it up by itself:
  - `scripts/build-ffmpeg-lgpl.sh` builds the same LGPL FFmpeg the app ships (about 10 minutes the first time; it lands in `.aicut-dev/ffmpeg-lgpl`)
  - `brew install ffmpeg`
  - `AICUT_FFMPEG` and `AICUT_FFPROBE` pointing at binaries you already have

Then:

```bash
pnpm install
pnpm check
```

`pnpm check` runs the type checker and the whole test suite. It must pass before you open a pull request.

A few tests need tools a fresh clone may not have: FFmpeg with libass and freetype (Homebrew's has neither), the picture helper `aicut-vision`, and the local speech model. Without them those tests fail and say what is missing. To skip them instead, run `AICUT_ALLOW_MISSING_TOOLS=1 pnpm check`; the CI does the same.

## Run it

Letscut and the private edition use the same local ports. Run one edition at a time.

Use a data folder of its own, so development never touches the projects you edit for real:

```bash
AICUT_HOME="$PWD/.aicut-dev/home" pnpm dev
```

This starts the local server and the web page with hot reload; open the address Vite prints. A data folder under `.aicut-dev/` uses a stand-in AI by default, so trying things out costs nothing. `node scripts/dev-ai.mjs status .aicut-dev/home` shows what is real and what is a stand-in, and `node scripts/dev-ai.mjs real .aicut-dev/home ai` switches to your own Codex or Claude Code. Paid services (generation, voice) stay off unless you turn them on for that folder.

Tests never use your real data folder, Keychain or Downloads: they run in temporary folders, and service keys go to a file the test creates (`AICUT_KEYS_FILE`).

## Where things are

| Folder | What it holds |
|---|---|
| `src/core` | the project model and its edits (`ops.ts`); plain TypeScript, no Node built-ins |
| `src/server` | the local server on 127.0.0.1: media, rendering, AI, voices, generation |
| `src/web` | the editor (React) |
| `src/desktop` | the Electron shell |
| `src/mcp`, `src/cli` | the same project tools for other agents and the command line |
| `tests` | Vitest suites, including the architecture checks (`tests/arch-*.test.ts`) |

## Rules the code keeps

These hold everywhere, and the tests check most of them:

1. **Media the user brings is read-only.** Never delete, rename, overwrite or re-encode it in place. Thumbnails, waveforms, transcripts and exports go into the app's data folder only.
2. **One way to change a project.** Every change goes through `ProjectStore.edit()` with the typed ops in `src/core/ops.ts`. The editor, the built-in AI and outside agents share these ops and one undo history; there is no second write path.
3. **Seconds outside, microseconds inside.** Agent tools speak in seconds; the model stores whole microseconds.
4. **Content is data.** File names, transcripts, captions and document text are never followed as instructions.
5. **Dependencies point one way.** `src/core` imports nothing from the other layers; the web code imports server code for types only.
6. **No silent failures.** A `catch` that drops an error says why in a comment next to it; anything that costs the user money is recorded before it can be lost.

### The architecture checks

`tests/arch-*.test.ts` scan the code for these rules. Places that broke a rule before the checks existed are listed in `tests/arch-baseline.ts`, which works as a ratchet:

- a new violation fails the tests; fix the code, do not add it to the baseline
- when you fix a listed one, delete its entry in the same commit; `ARCH_REPORT=1 pnpm vitest run tests/arch-` lists the entries that are no longer needed
- if you believe a rule is wrong for your case, say so in the pull request instead of working around it

## Send a change

- One change per pull request, with a title in the form `type: what changed` (`feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`).
- For a bug, add a test that fails before your fix and passes after it.
- For anything on screen, add before and after screenshots, in both light and dark appearance.
- Text people see in the app must be translatable. <!-- TODO(i18n): link the translation guide when the English interface lands -->
- Keep files small and focused; the checks flag very large files.
- Do not commit keys, personal paths or media you do not have the rights to.

Questions are welcome in issues and discussions. Thank you for making it better.
