import { useEffect, useState } from "react";
import { navigate } from "../App.tsx";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { openWindow, wantsNewWindow } from "../lib/windows.ts";
import { I } from "../components/icons.tsx";
import { VideoThumb } from "../components/MediaPreview.tsx";
import { Modal } from "../components/Modal.tsx";
import { api, mediaUrl, type ProjectSummary } from "../lib/api.ts";
import { ago, bytes, dur, errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { readOnlyTip, READ_ONLY_TAG } from "../lib/read-only.ts";
import { t } from "../../core/i18n/index.ts";

interface Props { projects: ProjectSummary[]; onChanged: () => void }

/** The edited video's own pictures (composited from the timeline, src/server/project-strip.ts), per version. */
const picture = (p: ProjectSummary, kind: "poster" | "strip") => `/api/projects/${p.id}/${kind}.jpg?v=${encodeURIComponent(p.updatedAt)}`;
/** Strips made ahead of the first hover (about 2 s each, one at a time on the server). */
const WARM = 8;

/** Recent projects with a "⋯" / right-click menu: open, rename, reveal in Finder, delete to Trash. */
export function ProjectGrid({ projects, onChanged }: Props) {
  const toast = useEditor((s) => s.toast);
  const [menu, setMenu] = useState<{ p: ProjectSummary; x: number; y: number } | null>(null);
  const [confirm, setConfirm] = useState<ProjectSummary | null>(null);
  const [renaming, setRenaming] = useState<ProjectSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const total = projects.reduce((n, p) => n + p.sizeBytes, 0);

  // make the first cards' filmstrips while the page sits idle, so hovering shows frames at once
  useEffect(() => {
    let stop = false;
    const warm = projects.filter((p) => p.duration > 0).slice(0, WARM);
    void (async () => {
      for (const p of warm) {
        if (stop) return;
        await new Promise<void>((done) => { const img = new Image(); img.onload = img.onerror = () => done(); img.src = picture(p, "strip"); });
      }
    })();
    return () => { stop = true; };
  }, [projects]);

  const run = (fn: () => Promise<unknown>) => () => { fn().catch((e) => toast({ tone: "error", text: errText(e) })); };

  const items = (p: ProjectSummary): MenuEntry[] => [
    { label: t("home.open"), icon: <I.film size={15} />, onSelect: () => navigate(p.id) },
    { label: t("home.openNewWindow"), hint: t("home.openNewWindowHint"), icon: <I.layout size={15} />, onSelect: () => openWindow({ project: p.id }) },
    { label: t("home.rename"), icon: <I.text size={15} />, onSelect: () => setRenaming(p) },
    "divider",
    { label: t("home.revealProject"), icon: <I.folder size={15} />, onSelect: run(() => api.revealProject(p.id, "project")) },
    { label: t("home.openExports"), icon: <I.download size={15} />, onSelect: run(() => api.revealProject(p.id, "exports")) },
    "divider",
    { label: t("home.deleteProject"), icon: <I.trash size={15} />, danger: true, onSelect: () => setConfirm(p) },
  ];

  const remove = async (p: ProjectSummary) => {
    setBusy(true);
    try {
      const r = await api.deleteProject(p.id);
      toast({ tone: "ok", text: t("home.movedToTrash", { name: p.name, size: bytes(r.freedBytes) }) });
      setConfirm(null);
      onChanged();
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p className="muted small section-sub">{t("home.projectsSummary", { n: projects.length, size: bytes(total) })}</p>
      <ul className="project-grid">
        {projects.map((p) => (
          <li key={p.id} onContextMenu={(e) => { e.preventDefault(); setMenu({ p, x: e.clientX, y: e.clientY }); }}>
            <button className="project-card" onClick={(e) => (wantsNewWindow(e) ? openWindow({ project: p.id }) : navigate(p.id))} onAuxClick={(e) => { if (e.button === 1) openWindow({ project: p.id }); }} title={t("home.openProjectTip", { name: p.name })}>
              <span className="project-thumb" style={{ aspectRatio: `${p.settings.width} / ${p.settings.height}` }}>
                {p.duration > 0 ? <VideoThumb poster={picture(p, "poster")} strip={picture(p, "strip")} duration={p.duration} aspect={p.settings.width / p.settings.height} title={p.name} />
                  : p.cover ? <VideoThumb poster={mediaUrl(p.id, p.cover, "poster.jpg")} duration={0} aspect={p.settings.width / p.settings.height} title={p.name} />
                  : <span className="project-empty"><I.film size={22} /><em>{t("home.noMedia")}</em></span>}
                {p.duration > 0 && <span className="thumb-dur">{dur(p.duration)}</span>}
              </span>
              <span className="project-name" data-user-content>{p.name}{p.readOnly && <span className="chip warn" title={readOnlyTip(p.readOnly)}>{READ_ONLY_TAG}</span>}</span>
              <span className="project-meta">{t("home.projectMeta", { ago: ago(p.updatedAt), n: p.assets, size: bytes(p.sizeBytes) })}</span>
            </button>
            <button className="card-more" aria-label={t("home.moreOf", { name: p.name })} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ p, x: r.left, y: r.bottom + 4 }); }}>
              <I.more size={16} />
            </button>
          </li>
        ))}
      </ul>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items(menu.p)} onClose={() => setMenu(null)} />}
      {confirm && (
        <Modal title={t("home.deleteTitle")} onClose={() => setConfirm(null)} width={460}
          footer={<><button className="btn ghost" onClick={() => setConfirm(null)}>{t("common.cancel")}</button><button className="btn danger" disabled={busy} onClick={() => void remove(confirm)}><I.trash size={14} />{t("home.moveToTrash")}</button></>}>
          <p><strong data-user-content>{t("common.quoted", { name: confirm.name })}</strong>{t("home.deleteBody", { size: bytes(confirm.sizeBytes) })}</p>
          <p className="muted small">{t("home.deleteKeeps")}</p>
        </Modal>
      )}
      {renaming && (
        <Modal title={t("home.renameProject")} onClose={() => setRenaming(null)} width={420}>
          <form onSubmit={(e) => {
            e.preventDefault();
            const v = new FormData(e.currentTarget).get("name")?.toString().trim();
            if (!v || v === renaming.name) { setRenaming(null); return; }
            api.ops(renaming.id, [{ type: "rename", name: v }], t("home.renameProject")).then(() => { setRenaming(null); onChanged(); }).catch((err) => toast({ tone: "error", text: errText(err) }));
          }}>
            <input className="field" name="name" defaultValue={renaming.name} autoFocus />
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}><button className="btn primary" type="submit">{t("home.save")}</button></div>
          </form>
        </Modal>
      )}
    </>
  );
}
