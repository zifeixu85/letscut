import type { Shape } from "../types.ts";
import type { editor as zh } from "../zh/editor.ts";
import { chat } from "./editor/chat.ts";
import { captions } from "./editor/captions.ts";
import { inspector } from "./editor/inspector.ts";
import { shell } from "./editor/shell.ts";
import { visuals } from "./editor/visuals.ts";
import { preview } from "./editor/preview.ts";
import { timeline } from "./editor/timeline.ts";

export const editor = { ...chat, ...captions, ...inspector, ...shell, ...visuals, ...preview, ...timeline } satisfies Shape<typeof zh>;
