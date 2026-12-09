import { chat } from "./editor/chat.ts";
import { captions } from "./editor/captions.ts";
import { inspector } from "./editor/inspector.ts";
import { shell } from "./editor/shell.ts";
import { visuals } from "./editor/visuals.ts";
import { preview } from "./editor/preview.ts";
import { timeline } from "./editor/timeline.ts";

/**
 * the editor (剪辑台): panels, inspector, timeline, chat (src/web/**). One file per part (zh/editor/*.ts), each with its
 * own key prefix (chat.*, captions.* / transcript.*, inspector.* / media.* / audio.* / project.*, shell.* / scenes.* / export.*, text.* / visual.* / params.* / template.* / insert.* / broll.*,
 * preview.* / talk.* / output.* / cover.* / canvas.*, timeline.*),
 * so the parts can be filled in parallel; a key in two parts would silently win, tests/i18n-editor.test.ts checks there is none.
 */
export const editor = { ...chat, ...captions, ...inspector, ...shell, ...visuals, ...preview, ...timeline };
