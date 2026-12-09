/**
 * Development entry: the normal server with 「现场手记」 registered, until server/index.ts registers it
 *. Usage:
 *   AICUT_HOME=$PWD/.aicut-dev/home-fn AICUT_PORT=4416 AICUT_WEB_DIST=$PWD/dist/web-fn npx tsx src/server/fieldnotes/dev-server.ts
 */
import "./index.ts";

await import("../index.ts");
