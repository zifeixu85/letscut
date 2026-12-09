import { useState } from "react";
import { Modal } from "../components/Modal.tsx";
import { useEditor } from "../lib/store.ts";
import { ASSET_KINDS, assetsApi, folderName, useAssetsOpen, type AssetKind } from "./assetsApi.ts";
import { t } from "../../core/i18n/index.ts";

/** 存成资产（设计稿「资产细节 ①」）：用选中的几张图，起名、选种类、一句话，放在这条片子或我的资产，可以钉住 */
export function SaveAsset({ pid, cards, onClose }: { pid: string; cards: string[]; onClose: () => void }) {
  const toast = useEditor((s) => s.toast);
  const openLibrary = useAssetsOpen((s) => s.set);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<AssetKind>(ASSET_KINDS[0]!);
  const [look, setLook] = useState("");
  const [scope, setScope] = useState<"project" | "mine">("project");
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await assetsApi.save(pid, { name: name.trim(), kind, look: look.trim(), cards, pinned: scope === "project" && pinned, scope });
      toast({ tone: "ok", text: t("canvas.savedAs", { name: name.trim(), where: scope === "mine" ? t("canvas.myAssets") : t("canvas.thisFilmAssets") }) });
      openLibrary(true);
      onClose();
    } catch (e) {
      toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t("canvas.saveTitle", { n: cards.length })}
      onClose={onClose}
      width={440}
      footer={<><button type="button" className="btn ghost" onClick={onClose}>{t("common.cancel")}</button><button type="button" className="btn primary" disabled={!name.trim() || busy} onClick={() => void save()}>{t("canvas.saveAsset")}</button></>}
    >
      <form className="cnv-save" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label><span>{t("canvas.name")}</span><input autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={t("canvas.namePlaceholder")} /></label>
        <div className="cnv-save-row"><span>{t("canvas.kindLabel")}</span>
          <div className="seg" role="radiogroup" aria-label={t("canvas.kindLabel")}>
            {ASSET_KINDS.map((k) => <button type="button" key={k} role="radio" aria-checked={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{folderName(k)}</button>)}
          </div>
        </div>
        <label><span>{t("canvas.look")}</span><input value={look} maxLength={400} onChange={(e) => setLook(e.target.value)} placeholder={t("canvas.lookPlaceholder")} /></label>
        <div className="cnv-save-row"><span>{t("canvas.putIn")}</span>
          <div className="seg" role="radiogroup" aria-label={t("canvas.putIn")}>
            <button type="button" role="radio" aria-checked={scope === "project"} className={scope === "project" ? "on" : ""} onClick={() => setScope("project")}>{t("canvas.thisFilmShort")}</button>
            <button type="button" role="radio" aria-checked={scope === "mine"} className={scope === "mine" ? "on" : ""} onClick={() => setScope("mine")}>{t("canvas.myAssets")}</button>
          </div>
        </div>
        {scope === "project" && <label className="cnv-save-check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />{t("canvas.pinEvery")}</label>}
      </form>
    </Modal>
  );
}
