import type { CanvasEditInput } from "../../core/canvas/model.ts";
import { useEditor } from "../lib/store.ts";
import { t } from "../../core/i18n/index.ts";

/**
 * 画布的写：都是项目的一次编辑（op editCanvas），走 /api/projects/:id/ops，和时间线、分镜共用撤销。
 * 连着挪的几下带同一个 merge 键，并成一步（服务端认 merge 之前多带的字段会被忽略，挪动各算一步）。
 */
export async function editCanvas(pid: string, edit: CanvasEditInput, label: string, merge?: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/projects/${pid}/ops`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-aicut-client": "1" },
      body: JSON.stringify({ ops: [{ type: "editCanvas", ...edit }], label, ...(merge ? { merge } : {}) }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? t("canvas.saveFailed", { status: res.status }));
    }
    return true;
  } catch (e) {
    useEditor.getState().toast({ tone: "error", text: t("canvas.notSaved", { reason: e instanceof Error ? e.message : String(e) }) });
    return false;
  }
}
