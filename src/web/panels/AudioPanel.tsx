import { useEffect, useState } from "react";
import { I } from "../components/icons.tsx";
import { AudioRow, stopAudio } from "../components/MediaPreview.tsx";
import { SettingsDialog } from "../components/SettingsDialog.tsx";
import { State } from "../components/States.tsx";
import { api, mediaUrl, type LibraryItem } from "../lib/api.ts";
import { errText, tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { OnlineSounds } from "../sound/OnlineSounds.tsx";
import { AiAudio } from "./AiAudio.tsx";
import { t as tr } from "../../core/i18n/index.ts";

const roleName = (role: "music" | "sfx" | "voice"): string => tr(`editor.media.role.${role}`);

export function AudioPanel() {
  const project = useEditor((s) => s.project)!;
  const playhead = useEditor((s) => s.playhead);
  const toast = useEditor((s) => s.toast);
  const edit = useEditor((s) => s.edit);
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<"music" | "sfx" | "online">("music");
  const [settings, setSettings] = useState(false);

  const load = () => { setFailed(null); return api.library().then(setItems).catch((e) => { setItems([]); setFailed(errText(e)); }); };
  useEffect(() => { void load(); return () => stopAudio(); }, []);

  const add = async (path: string, role: "music" | "sfx" | "voice") => {
    try {
      await api.addAudio(project.id, path, role, role === "music" ? 0 : playhead);
      toast({ tone: "ok", text: role === "music" ? (project.settings.ducking === false ? tr("editor.audio.musicLaid") : tr("editor.audio.musicLaidDucked")) : tr("editor.audio.addedAt", { at: tc(playhead) }) });
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const importAudio = async (role: "music" | "sfx" | "voice") => {
    const r = await api.pick("files", role === "voice" ? tr("editor.audio.pickVoice") : tr("editor.audio.pickMusic"));
    for (const path of r.paths) await add(path, role);
  };

  const music = project.tracks.filter((t) => t.kind === "music").flatMap((t) => t.clips);
  // ducking is a switch first; how low the music goes is only shown while it is on
  const ducking = project.settings.ducking !== false;
  const used = new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.assetId)));
  const own = project.assets.filter((a) => a.kind === "audio" && (a.role === "music" || a.role === "sfx" || a.role === "voice"));
  const term = q.trim();
  const list = (items ?? []).filter((x) => x.category === cat && (!term || x.name.includes(term) || x.tags.some((t) => t.includes(term))));

  return (
    <div className="audio-panel">
      <AiAudio />
      <div className="duck-card">
        <label className="duck-switch" title={tr("editor.audio.duckTip")}>
          <span>
            <strong>{tr("editor.audio.duck")}</strong>
            <span className="muted small">{ducking ? tr("editor.audio.duckOn", { n: Math.round(project.settings.duckTo * 100) }) : tr("editor.audio.duckOff")}</span>
          </span>
          <input type="checkbox" role="switch" className="switch" checked={ducking} aria-label={tr("editor.audio.duck")}
            onChange={(e) => void edit([{ type: "updateSettings", patch: { ducking: e.target.checked } }], e.target.checked ? tr("editor.audio.duckOnUndo") : tr("editor.audio.duckOffUndo"))} />
        </label>
        {ducking && (
          <input type="range" min={0.05} max={1} step={0.05} value={project.settings.duckTo} aria-label={tr("editor.audio.duckLevelAria")}
            onChange={(e) => useEditor.setState({ project: { ...project, settings: { ...project.settings, duckTo: Number(e.target.value) } } })}
            onPointerUp={(e) => void edit([{ type: "updateSettings", patch: { duckTo: Number((e.target as HTMLInputElement).value) } }], tr("editor.audio.duckLevelUndo"))} />
        )}
      </div>
      {music.length > 0 && <p className="muted small pad">{tr("editor.audio.musicCount", { n: music.length })}</p>}

      <div className="audio-scroll">
        {own.length > 0 && (
          <section className="audio-group">
            <h4>{tr("editor.audio.ownHeading")} <span className="muted small">{own.length}</span></h4>
            {own.map((a) => (
              <AudioRow key={a.id} id={`asset:${a.id}`} url={mediaUrl(project.id, a.id)} name={a.name.replace(/\.[^.]+$/, "")} duration={a.duration}
                peaks={{ kind: "asset", projectId: project.id, assetId: a.id }}
                badge={a.code ? <em className="chip ai" title={tr("editor.audio.aiBadgeTip")}>{tr("editor.media.aiGenerated")}</em> : undefined}
                meta={`${roleName(a.role as "music" | "sfx" | "voice")} · ${used.has(a.id) ? tr("editor.audio.onTimeline") : tr("editor.audio.unused")}`}
                actions={<button className="btn sm" onClick={() => void add(a.path, a.role as "music" | "sfx" | "voice")} title={a.role === "music" ? tr("editor.audio.laidTip") : tr("editor.audio.addAtTip", { at: tc(playhead) })}>{a.role === "music" ? tr("editor.audio.laid") : tr("editor.audio.add")}</button>} />
            ))}
          </section>
        )}

        <section className="audio-group">
          <div className="panel-bar flat">
            <div className="tabs" role="tablist" aria-label={tr("editor.audio.catAria")}>
              <button role="tab" aria-selected={cat === "music"} className={cat === "music" ? "on" : ""} onClick={() => setCat("music")} title={tr("editor.audio.cat.musicTip")}>{tr("editor.audio.cat.music")}</button>
              <button role="tab" aria-selected={cat === "sfx"} className={cat === "sfx" ? "on" : ""} onClick={() => setCat("sfx")} title={tr("editor.audio.cat.sfxTip")}>{tr("editor.audio.cat.sfx")}</button>
              <button role="tab" aria-selected={cat === "online"} className={cat === "online" ? "on" : ""} onClick={() => setCat("online")} title={tr("editor.audio.cat.onlineTip")}>{tr("editor.audio.cat.online")}</button>
            </div>
            {cat !== "online" && <label className="search" title={tr("editor.audio.searchTip")}><I.search size={13} /><input placeholder={tr("editor.audio.search")} value={q} onChange={(e) => setQ(e.target.value)} /></label>}
          </div>
          {cat === "online" ? <OnlineSounds /> : items === null ? (
            <div className="lib-skeleton" aria-label={tr("editor.audio.loadingAria")}>{[0, 1, 2, 3].map((i) => <i key={i} />)}</div>
          ) : failed ? (
            <State tone="error" icon={<I.close size={18} />} title={tr("editor.audio.libClosed")} actions={<button className="btn sm" onClick={() => void load()}>{tr("task.retry")}</button>}>{failed}</State>
          ) : list.length === 0 ? (
            <State icon={<I.music size={20} />} title={term ? tr("editor.audio.notFound", { term }) : cat === "music" ? tr("editor.audio.noLibrary") : tr("editor.audio.noSfx")}
              actions={<>{cat === "music" && !term && <button className="btn sm" onClick={() => setSettings(true)}><I.folder size={14} />{tr("editor.audio.addFolder")}</button>}<button className="btn sm ghost" onClick={() => void importAudio(cat)}><I.plus size={14} />{tr("editor.media.importFiles")}</button></>}>
              {term ? tr("editor.audio.tryOther") : cat === "music" ? tr("editor.audio.musicEmptyHint") : tr("editor.audio.sfxEmptyHint")}
            </State>
          ) : (
            <div className="lib-list">
              {list.map((it) => (
                <AudioRow key={it.id} id={`lib:${it.id}`} url={`/api/library/file?id=${encodeURIComponent(it.id)}`} name={it.name}
                  peaks={{ kind: "url", url: `/api/library/file?id=${encodeURIComponent(it.id)}` }}
                  meta={it.tags.slice(0, 3).join(" · ") || (it.license ? tr("editor.audio.license", { license: it.license }) : undefined)}
                  actions={<button className="btn sm" onClick={() => void add(it.path, it.category)} title={it.category === "music" ? tr("editor.audio.libMusicTip") : tr("editor.audio.addAtTip", { at: tc(playhead) })}>{cat === "music" ? tr("editor.audio.laid") : tr("editor.audio.add")}</button>} />
              ))}
            </div>
          )}
        </section>
      </div>
      <div className="panel-foot">
        <button className="btn sm ghost" onClick={() => void importAudio("voice")} title={tr("editor.audio.importVoiceTip")}><I.wave size={14} />{tr("editor.audio.importVoice")}</button>
        <button className="btn sm ghost" onClick={() => void importAudio(cat === "music" ? "music" : "sfx")} title={cat === "music" ? tr("editor.audio.importMusicTip") : tr("editor.audio.importSfxTip")}><I.plus size={14} />{cat === "music" ? tr("editor.audio.importMusic") : tr("editor.audio.importSfx")}</button>
      </div>
      {settings && <SettingsDialog tab="music" onClose={() => { setSettings(false); void load(); }} />}
    </div>
  );
}
