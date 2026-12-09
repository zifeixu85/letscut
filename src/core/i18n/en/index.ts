import { common } from "./common.ts";
import { task } from "./task.ts";
import { home } from "./home.ts";
import { start } from "./start.ts";
import { look } from "./look.ts";
import { settings } from "./settings.ts";
import { voices } from "./voices.ts";
import { skills } from "./skills.ts";
import { keys } from "./keys.ts";
import { storage } from "./storage.ts";
import { shortcuts } from "./shortcuts.ts";
import { exporting } from "./exporting.ts";
import { models } from "./models.ts";
import { workbenches } from "./workbenches.ts";
import { clips } from "./clips.ts";
import { remix } from "./remix.ts";
import { packaging } from "./packaging.ts";
import { localize } from "./localize.ts";
import { catalog } from "./catalog.ts";
import { editor } from "./editor.ts";
import { canvas } from "./canvas.ts";
import { generate } from "./generate.ts";
import { errors } from "./errors.ts";
import { record } from "./record.ts";
import type { Dict } from "../zh/index.ts";

/** every area of the Chinese table; each area file checks its own keys (types.ts) */
export const en: { [A in keyof Dict]: unknown } = { common, task, home, start, look, settings, voices, skills, keys, storage, shortcuts, exporting, models, workbenches, clips, remix, packaging, localize, catalog, editor, canvas, generate, errors, record };
