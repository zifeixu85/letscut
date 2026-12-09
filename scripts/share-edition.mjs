// esbuild plugin (scripts/share-edition.mjs) for the build that goes to other people (docs/keys.md): every edition slot
// resolves to its open file (scripts/edition-slots.mjs), even in a checkout that has private/, so the private build's
// platform address, local tool folders and the draft codec are not bundled at all. Use it with AICUT_EDITION=share:
// plugins: [shareEdition()].
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openSlots, slotFile } from "./edition-slots.mjs";

const ROOT = join(import.meta.dirname, "..");
/**
 * Names some strings still quote (rule sources, prompts): the edition lists them (OWNER_NAMES; the open edition has
 * none), and they become a neutral word in the share build. Read through the slot, so no file outside private/ names them.
 */
const { OWNER_NAMES } = await import(pathToFileURL(slotFile(ROOT, "@aicut/edition-core")).href);
const OWNER_NAME = OWNER_NAMES.length ? new RegExp(OWNER_NAMES.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g") : null;
const NEUTRAL = "作者";

export function shareEdition() {
  return {
    name: "aicut-share-edition",
    setup(build) {
      openSlots(ROOT).setup(build);
      // strings that quote who decided a rule would carry the name into the package (package-share.mjs scans for it);
      // the pro workbenches live in private/workbenches
      if (!OWNER_NAME) return;
      build.onLoad({ filter: /[\\/](src|private)[\\/].*\.tsx?$/ }, async (args) => {
        const text = await readFile(args.path, "utf8");
        OWNER_NAME.lastIndex = 0;
        if (!OWNER_NAME.test(text)) return undefined;
        return { contents: text.replace(OWNER_NAME, NEUTRAL), loader: args.path.endsWith("x") ? "tsx" : "ts" };
      });
    },
  };
}
