import { useEffect, useState } from "react";
import { clock } from "../../core/diff.ts";
import { Modal } from "../components/Modal.tsx";
import { mediaUrl } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import { canvasUse, type BoardShot } from "./genApi.ts";
import { t } from "../../core/i18n/index.ts";

/** 画布上的结果用回去的两个小窗：换成第 N 镜、取这一帧当图（设计稿第 12 版「用回去」） */

function useAct() {
  const toast = useEditor((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const act = async (p: () => Promise<{ label: string }>, done: () => void) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await p();
      toast({ tone: "ok", text: t("canvas.stepDone", { what: r.label.slice(r.label.search(/[\uFF1A:]/) + 1).trim() }) });
      done();
    } catch (e) {
      toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, act };
}

/** 换成第 N 镜：列出分镜的每一镜（现在用的图），点一镜就换；图片换分镜图，视频换这一镜的视频 */
export function ShotPicker({ pid, card, video, onClose }: { pid: string; card: string; video: boolean; onClose: () => void }) {
  const [shots, setShots] = useState<BoardShot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, act } = useAct();
  useEffect(() => { void canvasUse.shots(pid).then((r) => setShots(r.shots), (e: Error) => setError(e.message)); }, [pid]);
  const what = video ? t("canvas.shotVideo") : t("canvas.shotPicture");
  return (
    <Modal title={video ? t("canvas.intoShotTitleVideo") : t("canvas.intoShotTitlePicture")} onClose={onClose} width={460}>
      <div className="cnv-shots">
        {error && <p className="cnv-dim">{error}</p>}
        {!shots && !error && <p className="cnv-dim">{t("canvas.loading")}</p>}
        {shots && !shots.length && <p className="cnv-dim">{t("canvas.noShots")}</p>}
        {shots?.map((s) => {
          const now = video ? s.clip : s.frame;
          return (
            <button type="button" key={s.n} className="cnv-shot" disabled={busy} onClick={() => void act(() => canvasUse.shot(pid, card, s.n), onClose)} title={now ? t("canvas.replaceIn", { what }) : t("canvas.putInto", { what })}>
              <b>{t("canvas.shotNo", { n: s.n })}</b>
              <span className="cnv-shot-thumb">{now ? <img src={mediaUrl(pid, now, video ? "poster.jpg" : undefined)} alt="" /> : <span className="cnv-dim">{t("canvas.emptyCard")}</span>}</span>
              <span className="cnv-shot-text">{s.picture}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}

/** 取这一帧当图：小窗里能播能拖（视频自己的进度条，不另加一条），停在哪一帧就取哪一帧，放在视频右边 */
export function FrameGrab({ pid, card, media, duration, onClose }: { pid: string; card: string; media: string; duration: number; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const { busy, act } = useAct();
  return (
    <Modal
      title={t("canvas.grabTitle")}
      onClose={onClose}
      width={520}
      footer={<><span className="cnv-dim cnv-grab-at">{t("canvas.grabAt", { at: at.toFixed(1), total: clock(duration) })}</span><button type="button" className="btn ghost" onClick={onClose}>{t("common.cancel")}</button><button type="button" className="btn primary" disabled={busy} onClick={() => void act(() => canvasUse.frame(pid, card, at), onClose)}>{t("canvas.grabButton")}</button></>}
    >
      <div className="cnv-grab">
        <video src={mediaUrl(pid, media)} controls preload="auto" onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} onSeeked={(e) => setAt(e.currentTarget.currentTime)} aria-label={t("canvas.grabVideo")} />
      </div>
    </Modal>
  );
}
