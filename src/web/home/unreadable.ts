import type { Unreadable } from "../../server/store-files.ts";
import { t } from "../../core/i18n/index.ts";

/** where the previous good save is put back (src/server/app.ts) */
export const recoverPath = (id: string): string => `/api/projects/${encodeURIComponent(id)}/recover`;

/** the line under a project's name: what is wrong, and that there is nothing to go back to when there is not */
export const brokenNote = (p: Pick<Unreadable, "problem" | "canRestore">): string => (p.canRestore ? p.problem : t("home.brokenNoBackup", { problem: p.problem }));

/** the server falls back to the folder name when no good copy holds the real one: say so instead of showing an id */
export const brokenName = (p: Pick<Unreadable, "id" | "name">): string => (p.name === p.id ? t("home.brokenNoName") : p.name);
