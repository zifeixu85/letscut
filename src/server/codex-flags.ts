/**
 * Codex features the app's calls never use, switched off on every `codex exec` (and `exec resume`): Codex 0.166 syncs
 * its plugin catalog and the ChatGPT apps' tool list from chatgpt.com each time it starts, about 30 MB a call that a
 * local cache does not stop. Measured 2026-11-12 (same prompt, gpt-6-astra, low effort): 31.8 MB down as it was,
 * 1.4 MB with these two off, the answers alike. The app's own tools are MCP servers (aicut) and its own skill tools,
 * and live web search is Codex's own `web_search` setting: none of them is a plugin or an app.
 *
 * Written as `-c features.<name>=false` rather than `--disable <name>`. `codex exec --help` says the two are the same,
 * but a Codex that does not know a feature stops the whole call on `--disable` ("Unknown feature flag"), while it
 * passes over a `-c` setting it does not know — so an older or newer Codex without these features still runs.
 *
 * `analytics.enabled=false` stops Codex's built-in Statsig metrics exporter (learn.chatgpt.com/docs/config-file/
 * config-reference: "`false` disables the built-in Statsig metrics exporter"). It is set for the processes we start only,
 * never in the user's Codex config. Measured 2026-11-12, two small calls without web search: about 0.05 MB up instead
 * of 0.7–0.8 MB (nothing sent to ab.chatgpt.com), 0.4–0.7 MB down, the answers as before.
 */
export const CODEX_LEAN: readonly string[] = ["-c", "features.plugins=false", "-c", "features.apps=false", "-c", "analytics.enabled=false"];
