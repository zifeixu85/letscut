/**
 * 「现场手记」 in the editor: the 16:9 engine's layouts as parameterised graphics, its global layers
 * generated from the timeline, and an import of engine folders. Importing this module registers the agent
 * tools; call `registerFieldnotes(services)` once at startup (the first tool call also does it) so the style
 * is in the graphics registry and the generated layers follow every edit.
 */
import "./tools.ts";
import "../parity/tools.ts";

export { registerFieldnotes } from "./register.ts";
export { registerFieldnotesTemplates } from "../../core/fieldnotes/registry.ts";
export { editGraphic, exportJob, syncProject } from "./service.ts";
export { importEngineFolder } from "./importer.ts";
