import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { blankComments, codeFiles, REPO } from "./arch-lib.ts";

/**
 * The architecture tests read the whole of src/ (825 files, 6 MB) and blank out the comments: about 0.2 s of CPU, and
 * every arch test file did it again in its own process (six of them timed out at 5 s with the Mac at
 * load 30–47). This global setup of the quick group does it once, before the workers start, into one file; each arch
 * test file then loads that (about 30 ms) through arch-lib's source(). The snapshot is the code as it was when the run
 * started; a file not in it (added since, or outside src/) is read from disk as before.
 */
declare module "vitest" {
  export interface ProvidedContext {
    /** the snapshot file: [repo-relative path, text, text with comments blanked][] */
    archSnapshot: string;
  }
}

export default function setup(project: TestProject): () => void {
  const file = join(tmpdir(), `aicut-arch-snapshot-${process.pid}.json`);
  const rows = codeFiles().map((f) => {
    const text = readFileSync(join(REPO, f), "utf8");
    return [f, text, blankComments(text)];
  });
  writeFileSync(file, JSON.stringify(rows));
  project.provide("archSnapshot", file);
  return () => rmSync(file, { force: true });
}
