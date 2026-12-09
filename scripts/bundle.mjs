// Bundle server, MCP and CLI into self-contained ESM files for the packaged app (dist/app).
import { build } from "esbuild";
import { shareEdition } from "./share-edition.mjs";
import { writeModuleLists } from "./workbench-modules.mjs";

// the installed workbench modules, from the folders that have a manifest
writeModuleLists();

// AICUT_EDITION=share: the build that goes to other people, without the private build's platform address or local tools (docs/keys.md).
// Otherwise esbuild resolves the edition slots through tsconfig paths: private/ when the checkout has it
// (scripts/edition-slots.mjs); AICUT_NO_PRIVATE=1 builds the open edition here.
const share = process.env.AICUT_EDITION === "share" || process.env.AICUT_NO_PRIVATE === "1";

const shared = {
  plugins: share ? [shareEdition()] : [],
  // the share build drops comments: they quote a product decisions and name his projects
  ...(share ? { minifyWhitespace: true, legalComments: "none" } : {}),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: "dist/app",
  external: ["bufferutil", "utf-8-validate"],
  banner: { js: "import { createRequire as __aicutCreateRequire } from 'node:module'; const require = __aicutCreateRequire(import.meta.url);" },
  logLevel: "warning",
};

await build({ ...shared, entryPoints: { server: "src/server/index.ts", mcp: "src/mcp/index.ts", cli: "src/cli/run.ts" }, outExtension: { ".js": ".mjs" } });
console.log(`bundled${share ? " (share edition)" : ""} → dist/app/{server,mcp,cli}.mjs`);
