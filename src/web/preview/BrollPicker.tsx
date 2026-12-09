import { useEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { pathParts } from "../../core/file-names.ts";
import { api, mediaUrl } from "../lib/api.ts";
import { libraryFileUrl, libraryPosterUrl, visualsApi, type BrollCandidate, type VisualSettingsView } from "./visualsApi.ts";

/**
 * Pick footage for what is being said: the project's unused clips, the user's footage folders and online
 * stock (Pexels / Pixabay with the user's own API key). Hover a card to play it.
 */

const sourceName = (s: BrollCandidate["source"]): string => ({ project: t("editor.broll.sourceProject"), library: t("editor.broll.sourceLibrary"), folder: t("editor.broll.sourceFolder"), stock: t("editor.broll.sourceStock") })[s];

function thumbOf(c: BrollCandidate, pid: string): string {
  if (c.stock) return c.stock.thumb;
  if (c.assetId) return mediaUrl(pid, c.assetId, "poster.jpg");
  return c.path ? libraryPosterUrl(c.path, pid) : "";
}

function videoOf(c: BrollCandidate, pid: string): string | undefined {
  if (c.kind !== "video") return undefined;
  if (c.stock) return c.stock.preview;
  if (c.assetId) return mediaUrl(pid, c.assetId);
  return c.path ? libraryFileUrl(c.path, pid) : undefined;
}

function Card({ c, pid, picked, onPick }: { c: BrollCandidate; pid: string; picked: boolean; onPick: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [hover, setHover] = useState(false);
  const src = videoOf(c, pid);
  const secs = c.duration ? `${(c.duration / 1e6).toFixed(1)}s` : c.kind === "image" ? t("editor.broll.image") : "";
  const tip = t("editor.broll.tip", { name: c.name, source: sourceName(c.source), why: c.why ?? "", credit: c.stock ? `${c.stock.author} · ${c.stock.license}` : "" });
  return (
    <button className={`vz-broll ${picked ? "on" : ""}`} onClick={onPick} title={tip}
      onPointerEnter={() => { setHover(true); void ref.current?.play().catch(() => {}); }}
      onPointerLeave={() => { setHover(false); ref.current?.pause(); }}>
      <span className="vz-broll-media">
        <img src={thumbOf(c, pid)} alt="" loading="lazy" draggable={false} />
        {src && <video ref={ref} src={hover ? src : undefined} muted loop playsInline preload="none" style={{ opacity: hover ? 1 : 0 }} />}
        <em className={`src ${c.source}`}>{sourceName(c.source)}</em>
        {secs && <em className="dur">{secs}</em>}
      </span>
      <span className="vz-broll-name" data-user-content>{c.name}</span>
      {c.why && <span className="vz-broll-why">{t("editor.broll.match", { why: c.why })}</span>}
    </button>
  );
}

export function SourcesForm({ onSaved }: { onSaved?: (s: VisualSettingsView) => void }) {
  const [s, setS] = useState<VisualSettingsView | null>(null);
  const [pexels, setPexels] = useState("");
  const [pixabay, setPixabay] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { void visualsApi.settings().then(setS).catch(() => {}); }, []);
  if (!s) return <div className="vz-empty">{t("editor.broll.loading")}</div>;
  const save = async (patch: Parameters<typeof visualsApi.saveSettings>[0], note: string) => {
    try { const next = await visualsApi.saveSettings(patch); setS(next); setMsg(note); onSaved?.(next); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <div className="vz-sources">
      <h4>{t("editor.broll.folders")} <small>{t("editor.broll.foldersHint")}</small></h4>
      <ul>
        {s.brollFolders.map((f) => (
          <li key={f}><span title={f}>{pathParts(f).slice(-2).join("/")}</span><button className="vz-x" title={t("editor.broll.removeFolderTip")} onClick={() => void save({ brollFolders: s.brollFolders.filter((x) => x !== f) }, t("editor.broll.folderRemoved"))}>×</button></li>
        ))}
        {!s.brollFolders.length && <li className="muted">{t("editor.broll.noFolders")}</li>}
      </ul>
      <button className="btn sm" onClick={async () => {
        const r = await api.pick("folder", t("editor.broll.pickFolder"));
        if (r.paths[0]) await save({ brollFolders: [...new Set([...s.brollFolders, r.paths[0]])] }, t("editor.broll.folderAdded"));
      }}>{t("editor.broll.addFolder")}</button>
      <h4>{t("editor.broll.stock")} <small>{t("editor.broll.stockHint")}</small></h4>
      <label className="vz-field" title={t("editor.broll.pexelsTip")}><span>Pexels {s.pexels && <em className="ok">{t("editor.broll.keySet")}</em>}</span><input type="password" value={pexels} placeholder={s.pexels ? t("editor.broll.keySavedPlaceholder") : t("editor.broll.keyPlaceholder")} onChange={(e) => setPexels(e.target.value)} /></label>
      <label className="vz-field" title={t("editor.broll.pixabayTip")}><span>Pixabay {s.pixabay && <em className="ok">{t("editor.broll.keySet")}</em>}</span><input type="password" value={pixabay} placeholder={s.pixabay ? t("editor.broll.keySavedPlaceholder") : t("editor.broll.keyPlaceholder")} onChange={(e) => setPixabay(e.target.value)} /></label>
      <div className="vz-row">
        <button className="btn sm primary" disabled={!pexels && !pixabay} onClick={() => { void save({ ...(pexels ? { pexelsKey: pexels } : {}), ...(pixabay ? { pixabayKey: pixabay } : {}) }, t("editor.broll.keysSaved")); setPexels(""); setPixabay(""); }}>{t("editor.broll.saveKeys")}</button>
        {(s.pexels || s.pixabay) && <button className="btn sm ghost" onClick={() => void save({ pexelsKey: "", pixabayKey: "" }, t("editor.broll.keysCleared"))}>{t("editor.broll.clearKeys")}</button>}
      </div>
      <p className="vz-note">{t("editor.broll.newsNote")}</p>
      {msg && <p className="vz-note ok">{msg}</p>}
    </div>
  );
}

export function BrollPicker({ projectId, initialQuery = "", queryEn, pickedRef, onPick, compact }: { projectId: string; initialQuery?: string; queryEn?: string; pickedRef?: string; onPick: (c: BrollCandidate) => void; compact?: boolean }) {
  const [q, setQ] = useState(initialQuery);
  const [items, setItems] = useState<BrollCandidate[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [sources, setSources] = useState(false);
  const search = async (query = q) => {
    setBusy(true);
    try {
      const r = await visualsApi.searchBroll(projectId, { query, queryEn: query === initialQuery ? queryEn : undefined, limit: compact ? 12 : 24 });
      setItems(r.items);
      setNotes(r.notes);
    } catch (e) { setNotes([e instanceof Error ? e.message : String(e)]); setItems([]); } finally { setBusy(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void search(initialQuery); }, [projectId, initialQuery]);
  return (
    <div className={`vz-picker ${compact ? "compact" : ""}`}>
      <form className="vz-search" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("editor.broll.queryPlaceholder")} aria-label={t("editor.broll.searchLabel")} />
        <button className="btn sm" type="submit" disabled={busy}>{busy ? t("editor.broll.searching") : t("editor.broll.search")}</button>
        <button type="button" className={`btn sm ghost ${sources ? "on" : ""}`} onClick={() => setSources(!sources)} title={t("editor.broll.sourcesTip")}>{t("editor.broll.sources")}</button>
      </form>
      {sources && <SourcesForm onSaved={() => void search()} />}
      {notes.map((n) => <p key={n} className="vz-note">{n}</p>)}
      {items && !items.length && !busy && <p className="vz-empty">{t("editor.broll.empty")}</p>}
      <div className="vz-broll-grid">
        {(items ?? []).map((c) => <Card key={c.ref} c={c} pid={projectId} picked={pickedRef === c.ref} onPick={() => onPick(c)} />)}
      </div>
    </div>
  );
}
