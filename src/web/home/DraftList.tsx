import { useState } from "react";
import { navigate } from "../App.tsx";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { I } from "../components/icons.tsx";
import { Modal } from "../components/Modal.tsx";
import { api, type DraftInfo } from "../lib/api.ts";
import { ago, bytes, dur, errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { t } from "../../core/i18n/index.ts";

/** what the server says of a draft beyond DraftInfo: opened from a 剪映 云小组, and whether it has a cover (src/jianying/draft.ts) */
type Draft = DraftInfo & { cloud?: boolean; cover?: string };

interface Props { drafts: Draft[]; onChanged: () => void }

const coverUrl = (folder: string) => `/api/jianying/cover?folder=${encodeURIComponent(folder)}`;

/**
 * 剪映 drafts: import a copy, reveal in Finder, delete the ones the app exported. Those opened from a 剪映 云小组 are
 * listed too; any other draft folder can be picked by hand (自动识别，也能选文件夹打开).
 */
export function DraftList({ drafts, onChanged }: Props) {
  const toast = useEditor((s) => s.toast);
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ d: Draft; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<Draft | null>(null);
  const [filter, setFilter] = useState<"all" | "aicut">("all");
  const [showAll, setShowAll] = useState(false);
  const list = drafts.filter((d) => filter === "all" || d.fromAicut);
  const ours = drafts.filter((d) => d.fromAicut);

  const importFolder = async (folder: string) => {
    setBusy(folder);
    try {
      const r = (await api.jianyingImport(folder)) as Awaited<ReturnType<typeof api.jianyingImport>> & { copied?: number };
      r.warnings.slice(0, 2).forEach((w) => toast({ tone: "info", text: w }));
      if (r.copied) toast({ tone: "ok", text: t("home.draftsCopied", { n: r.copied }) });
      navigate(r.projectId);
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  const importDraft = (d: Draft) => importFolder(d.folder);
  /** a draft folder anywhere: a 云小组 one sits in a hidden folder, so the dialog says how to show those */
  const openFolder = async () => {
    try {
      const r = await api.pick("folder", t("home.pickDraftFolder"));
      if (r.paths[0]) await importFolder(r.paths[0].replace(/\/$/, ""));
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    }
  };

  const remove = async (d: DraftInfo) => {
    setBusy(d.folder);
    try {
      await api.jianyingDelete(d.folder);
      toast({ tone: "ok", text: t("home.draftRemoved", { name: d.name }) });
      setConfirm(null);
      onChanged();
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  const items = (d: Draft): MenuEntry[] => [
    { label: t("home.importAsNew"), icon: <I.plus size={15} />, disabled: !d.readable, onSelect: () => void importDraft(d) },
    ...(d.projectId ? [{ label: t("home.openSource"), icon: <I.film size={15} />, onSelect: () => navigate(d.projectId!) }] : []),
    { label: t("home.reveal"), icon: <I.folder size={15} />, onSelect: () => void api.reveal(d.folder).catch((e) => toast({ tone: "error", text: errText(e) })) },
    { label: t("home.openEditorApp"), icon: <I.jianying size={15} />, onSelect: () => void api.openJianying() },
    "divider",
    { label: t("home.deleteDraft"), icon: <I.trash size={15} />, danger: true, disabled: !d.fromAicut, hint: d.fromAicut ? undefined : t("home.deleteDraftOnlyOurs"), onSelect: () => setConfirm(d) },
  ];

  const shown = showAll ? list : list.slice(0, 12);

  return (
    <>
      <div className="draft-head">
        <div className="seg sm" role="radiogroup" aria-label={t("home.draftFilter")}>
          <button role="radio" aria-checked={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>{t("home.allDrafts", { n: drafts.length })}</button>
          <button role="radio" aria-checked={filter === "aicut"} className={filter === "aicut" ? "on" : ""} onClick={() => setFilter("aicut")}>{t("home.ourDrafts", { n: ours.length })}</button>
        </div>
        <span className="muted small">{t("home.draftsSize", { size: bytes(ours.reduce((n, d) => n + d.sizeBytes, 0)) })}</span>
        <button className="btn sm ghost draft-open" disabled={busy !== null} title={t("home.openDraftFolderTip")} onClick={() => void openFolder()}><I.folder size={14} />{t("home.openDraftFolder")}</button>
      </div>
      <ul className="draft-list">
        {shown.map((d) => (
          <li key={d.folder} className="draft-row" onContextMenu={(e) => { e.preventDefault(); setMenu({ d, x: e.clientX, y: e.clientY }); }}>
            {d.cover ? <img className="draft-cover" src={coverUrl(d.folder)} alt="" loading="lazy" draggable={false} /> : d.fromAicut ? <span className="draft-badge" title={t("home.exportedByUs")}>AI</span> : <I.jianying size={16} />}
            <span className="draft-main">
              <span className="draft-name">{d.name}</span>
              <span className="muted small">
                {d.cloud && <span className="chip draft-cloud" title={t("home.cloudDraftTip")}>{t("home.cloudDraft")}</span>}
                {d.fromAicut && d.cover && <span className="chip draft-cloud" title={t("home.exportedByUs")}>AI</span>}
                {d.duration ? dur(d.duration) : "—"} · {bytes(d.sizeBytes)} · {ago(new Date(d.modified).toISOString())}
              </span>
            </span>
            <button className="btn sm" disabled={!d.readable || busy !== null} title={d.readable ? t("home.importTip") : d.unreadable ?? t("home.needsEditorApp")} onClick={() => void importDraft(d)}>
              {busy === d.folder ? t("home.working") : t("home.import")}
            </button>
            <button className="icon-btn ghost" aria-label={t("home.moreOf", { name: d.name })} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ d, x: r.left - 160, y: r.bottom + 4 }); }}><I.more size={16} /></button>
          </li>
        ))}
      </ul>
      {list.length > 12 && <button className="btn sm ghost show-more" onClick={() => setShowAll(!showAll)}>{showAll ? t("home.collapse") : t("home.showAll", { n: list.length })}</button>}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items(menu.d)} onClose={() => setMenu(null)} />}
      {confirm && (
        <Modal title={t("home.deleteDraftTitle")} onClose={() => setConfirm(null)} width={460}
          footer={<><button className="btn ghost" onClick={() => setConfirm(null)}>{t("common.cancel")}</button><button className="btn danger" disabled={busy !== null} onClick={() => void remove(confirm)}><I.trash size={14} />{t("home.moveToTrash")}</button></>}>
          <p>{t("home.draftWord")}<strong data-user-content>{t("common.quoted", { name: confirm.name })}</strong>{t("home.deleteDraftBody", { size: bytes(confirm.sizeBytes) })}</p>
          <p className="muted small">{t("home.deleteDraftKeeps")}</p>
        </Modal>
      )}
    </>
  );
}
