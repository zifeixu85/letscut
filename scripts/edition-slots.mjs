// The edition slots (open-source readiness A2): the code imports what differs
// between builds by an alias, and gets the private / commercial file when private/ is in the checkout, the open file
// otherwise. private/ is left out of the public repository, so the open file is the default.
//
// One rule, read by every tool:
//   - tsc, tsx and esbuild: tsconfig.json "paths", private file first, open file second (they take the first that exists)
//   - vite and vitest: editionSlotsPlugin() below (vite does not read tsconfig paths)
//   - the build for other people (scripts/share-edition.mjs): openSlots() forces the open files
// AICUT_NO_PRIVATE=1 makes vite / vitest / the packaging config ignore private/ (to try the open build here).
// tests/open-edition.test.ts keeps tsconfig.json in step with this list.

import { existsSync } from "node:fs";
import { join } from "node:path";

export const EDITION_SLOTS = {
  /** platform address, local voice toolkit, the FDE series (src/core/edition) */
  "@aicut/edition-core": { private: "private/edition/core.ts", open: "src/core/edition/open.ts" },
  /** the 剪映 draft codec bridge (src/jianying/codec.ts) */
  "@aicut/edition-jianying": { private: "private/edition/jianying.ts", open: "src/jianying/edition/open.ts" },
};

/**
 * Workbench modules (scripts/workbench-modules.mjs): imported as @aicut/workbench/<id>/<file>, found in the first root
 * that has the folder. tsconfig paths say the same ("@aicut/workbench/*": private first, then src).
 */
export const WORKBENCH_ALIAS = "@aicut/workbench/";
export const WORKBENCH_ROOTS = ["private/workbenches", "src/workbenches"];

/** Whether this checkout builds the private / commercial edition: private/ is there and not switched off. */
export const usePrivate = (root, env = process.env) => existsSync(join(root, "private")) && env.AICUT_NO_PRIVATE !== "1";

/** The file a slot resolves to in this checkout. */
export function slotFile(root, alias, env = process.env) {
  const slot = EDITION_SLOTS[alias];
  return join(root, usePrivate(root, env) && existsSync(join(root, slot.private)) ? slot.private : slot.open);
}

/** A module file by its alias path (<id>/<file>), in the first root that has the module. */
export function workbenchFile(root, rest, env = process.env) {
  const id = rest.split("/")[0];
  const found = WORKBENCH_ROOTS.find((r) => (!r.startsWith("private/") || usePrivate(root, env)) && existsSync(join(root, r, id)));
  return join(root, found ?? WORKBENCH_ROOTS[WORKBENCH_ROOTS.length - 1], rest);
}

/**
 * vite / vitest: resolve the slots the same way tsconfig paths do. The name says which edition: Vitest keys its
 * on-disk module cache (fsModuleCache) on plugin names, and a transformed file keeps the slot it was resolved to.
 */
export function editionSlotsPlugin(root) {
  return {
    name: `aicut-edition-slots:${usePrivate(root) ? "private" : "open"}`,
    enforce: "pre",
    resolveId(source) {
      if (source.startsWith(WORKBENCH_ALIAS)) return workbenchFile(root, source.slice(WORKBENCH_ALIAS.length));
      return source in EDITION_SLOTS ? slotFile(root, source) : null;
    },
  };
}

/** esbuild: every slot resolves to its open file, whatever is in the checkout (the build for other people). */
export function openSlots(root) {
  const filter = new RegExp(`^(${Object.keys(EDITION_SLOTS).map((a) => a.replace(/[/@-]/g, "\\$&")).join("|")})$`);
  return {
    name: "aicut-open-slots",
    setup(build) {
      build.onResolve({ filter }, (args) => ({ path: join(root, EDITION_SLOTS[args.path].open) }));
    },
  };
}

/** The electron-builder config `pnpm package` uses: the private one (which adds the draft codec) when private/ is used. */
export function builderConfig(root, env = process.env) {
  return usePrivate(root, env) && existsSync(join(root, "private/electron-builder.private.yml")) ? "private/electron-builder.private.yml" : "electron-builder.yml";
}

// `node scripts/edition-slots.mjs builder-config` prints the config path for package.json's package script
if (process.argv[1] && import.meta.filename === process.argv[1] && process.argv[2] === "builder-config") {
  process.stdout.write(builderConfig(join(import.meta.dirname, "..")));
}
