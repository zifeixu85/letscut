/**
 * A project a newer version wrote opens read-only (src/server/store-files.ts): the server refuses every change, and the
 * page says so up front. The full reason is said once (the 「只读」 tag beside the project name); a greyed control only
 * says it cannot change this project, in the 「名称：原因」 form of disabled tips.
 */
import { t } from "../../core/i18n/index.ts";

export const READ_ONLY_TAG = t("home.readOnly");

/** the tip on a control greyed by a read-only project */
export const lockedTip = (name: string): string => t("home.readOnlyLocked", { name });

/** what a stopped change says (a key, Enter): short; the tag carries the full reason */
export const READ_ONLY_STOP = t("common.readOnlyStop");

/** the tip on the 「只读」 tag: the server's own reason */
export const readOnlyTip = (reason: string): string => t("home.readOnlyTip", { reason });

/** a control's tip: its own, or why it is greyed */
export const tipOr = (readOnly: string | null | undefined, name: string, tip: string): string => (readOnly ? lockedTip(name) : tip);
