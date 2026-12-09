import { optionLabel, type ModelOption } from "../../core/agent-models.ts";
import { useEffect, useState } from "react";
import { OwnKeysSection } from "../keys/MyKeys.tsx";
import { api, type Capabilities, type PlatformStatus, type Runtime, type Settings, type VoiceSetup } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { checkRuntimes } from "../lib/runtimes.ts";
import { SHORTCUTS, keyLabel } from "../lib/shortcuts.ts";
import { applyTheme } from "../lib/theme.ts";
import { I } from "./icons.tsx";
import { ProgressLine } from "./ProgressLine.tsx";
import { Modal } from "./Modal.tsx";
import { ExportOptions } from "./ExportDialog.tsx";
import { effortOf, REASONING_EFFORTS } from "../../core/agent-effort.ts";
import { DEFAULT_EXPORT } from "../../core/export-video.ts";
import { WORKBENCH_TABS, WorkbenchPage, type WorkbenchTab } from "./WorkbenchSettings.tsx";
import { SETTINGS_EVENT } from "../lib/auto-flow.ts";
import type { WorkbenchId } from "../../workbenches/registry.ts";
import { SkillsPage } from "../skills/SkillsPage.tsx";
import { StorageSection } from "../storage/StorageSection.tsx";
import { CHINESE, VoiceHub, withDefault } from "../voices/index.ts";
import { AccentDot } from "../ui/AccentDot.tsx";
import { keyOf, LANG_NAMES, LANG_PREFS, t as tr, tOr, type LangPref } from "../../core/i18n/index.ts";
import { switchLang } from "../lib/lang.ts";
import { AccentSettings } from "../ui/AccentSettings.tsx";

function RuntimeCard({ rt, active, onPick }: { rt: Runtime; active: boolean; onPick: () => void }) {
  const ready = rt.installed && rt.loggedIn;
  return (
    <button className={`runtime ui-pick ${active ? "on" : ""}`} onClick={onPick} aria-pressed={active}>
      <span className="runtime-head">
        <strong>{rt.name}</strong>
        <span className={`dot ${ready ? "ok" : rt.installed ? "warn" : "bad"}`} aria-hidden="true" />
      </span>
      <span className="runtime-steps">
        <span className={rt.installed ? "ok" : ""}>{rt.installed ? "✓" : "·"} {tr("settings.ai.installed", { v: rt.version ? rt.version.replace(/^codex-cli\s*/, "") : "" })}</span>
        <span className={rt.loggedIn ? "ok" : ""}>{rt.loggedIn ? "✓" : "·"} {tr("settings.ai.loggedIn")}</span>
      </span>
      {rt.detail && <span className="runtime-detail">{rt.detail}</span>}
      {rt.path && <code className="runtime-path">{rt.path}</code>}
    </button>
  );
}

const EFFORT_KEY = { low: keyOf("settings.effort.low"), medium: keyOf("settings.effort.medium"), high: keyOf("settings.effort.high"), max: keyOf("settings.effort.max") } as const;

const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);

/** What runs on this Mac, and the optional model packs to download (big ones are not in the installer). */
function LocalSection() {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const toast = useEditor((s) => s.toast);
  const load = () => api.capabilities().then(setCaps).catch((e) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => { void load(); }, []);
  const downloading = caps?.packs.some((p) => p.download && p.download.status !== "error");
  useEffect(() => {
    if (!downloading) return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [downloading]);
  const act = (f: () => Promise<unknown>) => void f().then(load, (e) => toast({ tone: "error", text: errText(e) }));

  return (
    <section className="set-section">
      <h3>{tr("settings.tab.local")}</h3>
      <p className="muted small">{tr("settings.local.hint", { os: caps?.os ? caps.os.replace(/^Version /, "macOS ") : "" })}</p>
      <ul className="lc-list">
        {caps ? caps.local.map((c) => (
          <li key={c.id} className={`lc ${c.status}`}>
            <span className={`dot ${c.status === "ready" ? "ok" : c.status === "download" ? "warn" : "bad"}`} aria-hidden="true" />
            <span className="lc-text"><b>{tOr(`settings.cap.${c.id}.name`, c.name)}</b><small className="muted">{tOr(`settings.cap.${c.id}.detail`, c.detail)}</small></span>
            <span className="lc-state small">{c.status === "ready" ? tr("settings.local.ready") : c.status === "download" ? tr("settings.local.download") : tr("settings.local.need", { what: c.need ?? tr("settings.local.needSystem") })}</span>
          </li>
        )) : <li className="skeleton-row" />}
      </ul>
      <h3 className="lc-packs-title">{tr("settings.local.packs")}</h3>
      <p className="muted small">{tr("settings.local.packsHint")}</p>
      <ul className="lc-list">
        {caps?.packs.map((p) => {
          const d = p.download;
          const pct = d && d.total ? Math.min(100, Math.round((d.received / d.total) * 100)) : 0;
          return (
            <li key={p.id} className="lc pack">
              <span className="lc-text">
                <b>{tOr(`settings.pack.${p.id}.name`, p.name)} <span className="muted">{mb(p.size)} · {p.license}</span></b>
                <small className="muted">{tOr(`settings.pack.${p.id}.purpose`, p.purpose)}</small>
                {d && d.status !== "error" && (
                  <span className="pack-progress" role="status">
                    <ProgressLine value={d.status === "verifying" ? 1 : pct / 100} label={tOr(`settings.pack.${p.id}.name`, p.name)} />
                    <small className="muted">{d.status === "verifying" ? tr("settings.local.verifying") : `${mb(d.received)} / ${mb(d.total)}`}</small>
                  </span>
                )}
                {d?.status === "error" && <small className="pack-error">{d.message}</small>}
              </span>
              {p.installed ? (
                p.bundled ? <span className="lc-state small">{tr("settings.local.bundled")}</span>
                  : <button className="btn sm ghost" title={tr("settings.local.deleteTitle")} onClick={() => act(() => api.packRemove(p.id))}>{tr("settings.local.delete")}</button>
              ) : d && d.status !== "error" ? (
                <button className="btn sm ghost" onClick={() => act(() => api.packCancel(p.id))}>{tr("common.cancel")}</button>
              ) : (
                <button className="btn sm primary" title={tr("settings.local.downloadTitle")} onClick={() => act(() => api.packDownload(p.id))}><I.download size={14} />{d?.status === "error" ? tr("settings.retry") : tr("settings.local.downloadBtn")}</button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Video and image generation through 平台: address, access key (kept in the Keychain), balance, models. */
function CloudSection() {
  const [st, setSt] = useState<PlatformStatus | null>(null);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const toast = useEditor((s) => s.toast);
  const load = () => api.platform().then(setSt).catch((e) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => { void load(); }, []);
  const save = async (patch: { url?: string; key?: string | null; maxPerCall?: number; maxPerDay?: number }) => {
    setSaving(true);
    try { await api.savePlatform(patch); setKey(""); await load(); } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setSaving(false); }
  };
  // own keys (always in the build for other people): the services' keys instead of the platform's (docs/keys.md)
  if ((st as { source?: string } | null)?.source === "keys") return <OwnKeysSection />;
  const a = st?.account;
  const price = (m: { creditsPerSecond?: Record<string, number>; creditsPerImage?: number }) =>
    m.creditsPerSecond ? Object.entries(m.creditsPerSecond).map(([k, v]) => tr("settings.cloud.priceSec", { k, v })).join(" · ") : m.creditsPerImage ? tr("settings.cloud.priceImage", { n: m.creditsPerImage }) : "";

  return (
    <section className="set-section">
      <h3>{tr("settings.tab.cloud")}</h3>
      <p className="muted small">{tr("settings.cloud.hint")}</p>
      <div className="cloud-status">
        <span className={`dot ${st?.configured ? (st.error ? "warn" : "ok") : "bad"}`} aria-hidden="true" />
        {!st ? <span className="muted small">{tr("settings.cloud.checking")}</span>
          : !st.configured ? <span className="small">{tr("settings.cloud.notConnected")}</span>
          : st.error ? <span className="small">{st.error}</span>
          : a ? <span className="small"><b>{a.name}</b> · {tr("settings.cloud.balance", { n: a.available, yuan: (a.available / a.perYuan).toFixed(1) })}{a.low ? ` · ${tr("settings.cloud.low")}` : ""}{a.node ? ` · ${a.node}` : ""}</span>
          : <span className="small">{tr("settings.cloud.connected")}</span>}
      </div>
      <label className="set-field">
        <span>{tr("settings.cloud.key")}</span>
        <span className="cloud-key">
          <input className="field" type="password" autoComplete="off" spellCheck={false} placeholder={st?.configured ? tr("settings.cloud.keySaved") : "fcwj_…"} value={key} onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && key.trim()) void save({ key: key.trim() }); }} />
          <button className="btn sm primary" disabled={!key.trim() || saving} onClick={() => void save({ key: key.trim() })}>{tr("settings.save")}</button>
          {st?.configured && !st.fromEnv && <button className="btn sm ghost" disabled={saving} title={tr("settings.cloud.keyRemoveTitle")} onClick={() => void save({ key: null })}>{tr("settings.remove")}</button>}
        </span>
      </label>
      <p className="muted small">{tr("settings.cloud.keyHint")}</p>
      {st && (
        <div className="cloud-limits" role="group" aria-label={tr("settings.cloud.limits")}>
          <label className="set-field"><span>{tr("settings.cloud.perCall")}</span><input className="field num" type="number" min={0} step={10} defaultValue={st.limits.maxPerCall} key={`c${st.limits.maxPerCall}`} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0 && v !== st.limits.maxPerCall) void save({ maxPerCall: v }); }} /><em className="muted small">{tr("settings.cloud.perCallUnit", { yuan: (st.limits.maxPerCall / 10).toFixed(0) })}</em></label>
          <label className="set-field"><span>{tr("settings.cloud.perDay")}</span><input className="field num" type="number" min={0} step={50} defaultValue={st.limits.maxPerDay} key={`d${st.limits.maxPerDay}`} onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && v >= 0 && v !== st.limits.maxPerDay) void save({ maxPerDay: v }); }} /><em className="muted small">{tr("settings.cloud.perDayUnit", { n: st.limits.spentToday })}</em></label>
          <p className="muted small">{tr("settings.cloud.limitsHint")}</p>
        </div>
      )}
      <details className="set-adv">
        <summary>{tr("settings.cloud.address")}</summary>
        <label className="set-field"><span>{tr("settings.cloud.addressLabel")}</span><input className="field" defaultValue={st?.url ?? ""} key={st?.url} placeholder="https://…" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== st?.url) void save({ url: v }); }} /></label>
      </details>
      {st?.video && (
        <div className="cloud-models">
          <h4>{tr("settings.cloud.videoModels")} {st.video.default && <span className="muted small">{tr("settings.cloud.modelDefault", { name: st.video.models.find((m) => m.key === st.video!.default)?.name ?? st.video.default })}</span>}</h4>
          <ul>{st.video.models.map((m) => <li key={m.key}><b>{m.name}</b><span className="muted small">{m.modes?.includes("image") ? `${tr("settings.cloud.modeImage")} · ` : ""}{price(m)}</span></li>)}</ul>
        </div>
      )}
      {st?.image && st.image.models.length > 0 && (
        <div className="cloud-models">
          <h4>{tr("settings.cloud.imageModels")}</h4>
          <ul>{st.image.models.map((m) => <li key={m.key}><b>{m.name}</b><span className="muted small">{price(m)}</span></li>)}</ul>
        </div>
      )}
    </section>
  );
}

/** ~/Downloads instead of /Users/name/Downloads */
const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+/, "~").replace(/^[A-Za-z]:\\Users\\[^\\]+/, "~");

/** Where finished videos are saved: Downloads unless the user picks another folder. */
function ExportFolderSection({ save }: { save: (patch: Partial<Settings>) => Promise<void> }) {
  const [folder, setFolder] = useState<Awaited<ReturnType<typeof api.exportFolder>> | null>(null);
  const toast = useEditor((s) => s.toast);
  const load = () => api.exportFolder().then(setFolder).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => { void load(); }, []);
  const choose = async () => {
    const r = await api.pick("folder", tr("settings.export.pick")).catch(() => ({ paths: [] as string[] }));
    if (!r.paths[0]) return;
    await save({ exportDir: r.paths[0] });
    await load();
  };
  const reset = async () => { await save({ exportDir: "" }); await load(); };
  return (
    <section className="set-section">
      <h3>{tr("settings.export.title")}</h3>
      <p className="muted small">{tr("settings.export.hint")}</p>
      {!folder ? <div className="skeleton-row" /> : (
        <div className="export-folder">
          <I.folder size={16} />
          <code title={folder.path}>{shortPath(folder.path)}</code>
          {folder.isDefault && <em className="badge">{tr("settings.export.default")}</em>}
        </div>
      )}
      {folder?.missing && <p className="set-warn">{tr("settings.export.missing", { path: shortPath(folder.missing) })}</p>}
      <div className="set-actions">
        <button className="btn sm" onClick={() => void choose()}><I.folder size={14} />{tr("settings.export.change")}</button>
        {folder && <button className="btn sm ghost" onClick={() => void api.reveal(folder.path)}>{tr("settings.export.reveal")}</button>}
        {folder && !folder.isDefault && <button className="btn sm ghost" onClick={() => void reset()}>{tr("settings.export.reset")}</button>}
      </div>
    </section>
  );
}

function JianyingSection() {
  const [st, setSt] = useState<Awaited<ReturnType<typeof api.jianyingStatus>> | null>(null);
  useEffect(() => { api.jianyingStatus().then(setSt).catch(() => {}); }, []);
  const row = (ok: boolean, label: string, detail?: string) => (
    <li className={ok ? "ok" : ""}><span className={`dot ${ok ? "ok" : "warn"}`} />{label}{detail && <em>{detail}</em>}</li>
  );
  return (
    <section className="set-section">
      <h3>{tr("settings.jy.title")}</h3>
      {!st ? <div className="skeleton-row" /> : (
        <ul className="status-list">
          {row(st.installed, tr("settings.jy.app"), st.installed ? st.version : tr("settings.jy.notInstalled"))}
          {row(st.draftsFound, tr("settings.jy.folder"), st.draftsRoot)}
          {row(st.codec, tr("settings.jy.io"), st.codec ? tr("settings.jy.ioOk") : tr("settings.jy.ioNo"))}
          {row(!st.running, st.running ? tr("settings.jy.running") : tr("settings.jy.notRunning"), st.running ? (st.pending ? tr("settings.jy.pending", { n: st.pending }) : tr("settings.jy.pendingNone")) : undefined)}
        </ul>
      )}
    </section>
  );
}

/**
 * 配音中心: the default voices (Chinese, and one per foreign language), the three
 * services, every voice, 我的录音, cloning and listening side by side. Every workbench picks its voices from here.
 */
function VoicePage({ settings, save, onCloud }: { settings: Settings; save: (patch: Partial<Settings>) => Promise<void>; onCloud: () => void }) {
  const [setup, setSetup] = useState<VoiceSetup | null>(null);
  const toast = useEditor((s) => s.toast);
  const load = () => api.voiceSetup().then(setSetup).catch((e: unknown) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => { void load(); }, []);
  if (!setup) return <div className="skeleton-row" />;
  const onDefault = async (lang: string, id: string | undefined) => {
    // Chinese is settings.voiceDefault ("" = automatic: my own voice, else a Mac voice); shown as the voice in use
    if (lang === CHINESE.code) { await save({ voiceDefault: id ?? "" }); await load(); }
    else await save({ voiceDefaults: withDefault(settings.voiceDefaults, lang, id) });
  };
  return (
    <VoiceHub defaults={{ ...settings.voiceDefaults, [CHINESE.code]: setup.defaultId }} onDefault={onDefault}
      ownService={settings.voiceProvider ?? setup.provider} onOwnService={async (id) => { await save({ voiceProvider: id }); await load(); }}
      onSetup={onCloud} />
  );
}

function ShortcutsSection() {
  return (
    <>
      {SHORTCUTS.map((g) => (
        <section key={g.group} className="set-section keys-group">
          <h3>{g.group}</h3>
          <dl className="keys-list">
            {g.items.map((s) => (
              <div key={s.label + s.keys.join("")}>
                <dt>{s.keys.map((k, i) => <kbd key={i}>{keyLabel(k)}</kbd>)}</dt>
                <dd>{s.label}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  );
}

type GeneralTab = "ai" | "voice" | "music" | "local" | "cloud" | "skills" | "jianying" | "storage" | "look" | "keys";
export type SettingsTab = GeneralTab | WorkbenchTab;
/** 通用: read by every workbench. 工作台: each workbench's own page (src/web/components/WorkbenchSettings.tsx). */
const GENERAL: Array<{ id: GeneralTab; label: string; icon: keyof typeof I }> = [
  { id: "ai", label: tr("settings.tab.ai"), icon: "sparkle" },
  { id: "jianying", label: tr("settings.tab.jianying"), icon: "download" },
  { id: "voice", label: tr("settings.tab.voice"), icon: "wave" },
  { id: "music", label: tr("settings.tab.music"), icon: "music" },
  { id: "cloud", label: tr("settings.tab.cloud"), icon: "film" },
  { id: "local", label: tr("settings.tab.local"), icon: "bolt" },
  { id: "skills", label: tr("settings.tab.skills"), icon: "wand" },
  { id: "storage", label: tr("settings.tab.storage"), icon: "trash" },
  { id: "look", label: tr("look.title"), icon: "sun" },
  { id: "keys", label: tr("settings.tab.keys"), icon: "command" },
];
const TABS: Array<{ id: SettingsTab; label: string }> = [...GENERAL, ...WORKBENCH_TABS];
const TAB_KEY = "aicut.settingsTab";
/** Inside a workbench the dialog opens at its page; elsewhere where it was left. */
const firstTab = (): SettingsTab => {
  const wb = new URLSearchParams(location.search).get("wb");
  const here = WORKBENCH_TABS.find((t) => t.workbench === wb);
  if (here) return here.id;
  try { const t = localStorage.getItem(TAB_KEY); return TABS.some((x) => x.id === t) ? (t as SettingsTab) : "ai"; } catch { return "ai"; }
};

function AiSettingsToggles({ settings, save }: { settings: Settings | null; save(patch: Partial<Settings>): Promise<void> }) {
  return (
    <>
      <label className="set-check">
        <input type="checkbox" checked={settings?.webAccess ?? true} disabled={!settings} onChange={(e) => void save({ webAccess: e.target.checked })} />
        <span><b>{tr("settings.ai.web")}</b><small className="muted">{tr("settings.ai.webHint")}</small></span>
      </label>
      <label className="set-check">
        <input type="checkbox" checked={settings?.followExternalAgent !== false} disabled={!settings} onChange={(e) => void save({ followExternalAgent: e.target.checked })} />
        <span><b>{tr("settings.ai.followExternalAgent")}</b><small className="muted">{tr("settings.ai.followExternalAgentHint")}</small></span>
      </label>
    </>
  );
}

export function SettingsDialog({ onClose, tab: initial }: { onClose: () => void; tab?: SettingsTab }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [runtimes, setRuntimes] = useState<Runtime[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [tab, setTab] = useState<SettingsTab>(initial ?? firstTab);
  const toast = useEditor((s) => s.toast);

  // the page's shared status (src/web/lib/runtimes.ts): the chat follows at once; retry = the button (「重新检测」)
  const detect = async (retry = false) => {
    setChecking(true);
    try { setRuntimes(await checkRuntimes({ retry })); } finally { setChecking(false); }
  };

  useEffect(() => {
    api.settings().then(setSettings).catch(() => {});
    void detect();
  }, []);

  const go = (t: SettingsTab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* private window */ } };

  const save = async (patch: Partial<Settings>) => {
    try {
      const s = await api.saveSettings(patch);
      setSettings(s);
      dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: s }));
      if (patch.theme) applyTheme(patch.theme);
      if (patch.codexPath !== undefined || patch.claudePath !== undefined) void detect();
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    }
  };

  const addMusicFolder = async () => {
    const r = await api.pick("folder", tr("settings.music.pick"));
    if (r.paths[0] && settings) await save({ musicFolders: [...new Set([...settings.musicFolders, r.paths[0]])] });
  };

  const pane = () => {
    if (tab.startsWith("wb:")) {
      const id = WORKBENCH_TABS.find((t) => t.id === tab)!.workbench;
      return <WorkbenchPage key={id} id={id} settings={settings} save={save} onGeneral={(t) => go(t)} onClose={onClose} />;
    }
    switch (tab) {
      case "ai": return (
        <section className="set-section">
          <div className="set-head">
            <h3>{tr("settings.ai.title")}</h3>
            <button className="btn sm ghost" onClick={() => void detect(true)} disabled={checking}>{checking ? tr("settings.ai.checking") : tr("settings.ai.recheck")}</button>
          </div>
          <p className="muted small">{tr("settings.ai.hint")}</p>
          <div className="runtime-grid">
            {runtimes ? runtimes.map((rt) => <RuntimeCard key={rt.id} rt={rt} active={settings?.agent === rt.id} onPick={() => void save({ agent: rt.id })} />) : <div className="skeleton-row" />}
          </div>
          <div className="set-field-block">
            <b>{tr("settings.ai.access")}</b>
            <span className="muted small">{tr("settings.ai.accessHint")}</span>
            <div className="seg" role="radiogroup" aria-label={tr("settings.ai.access")}>
              {([["open", tr("settings.ai.open"), tr("settings.ai.openTitle")], ["limited", tr("settings.ai.limited"), tr("settings.ai.limitedTitle")]] as const).map(([id, label, hint]) => (
                <button key={id} role="radio" aria-checked={(settings?.aiAccess ?? "open") === id} className={(settings?.aiAccess ?? "open") === id ? "on" : ""} disabled={!settings} title={hint} onClick={() => void save({ aiAccess: id })}>{label}</button>
              ))}
            </div>
            <span className="muted small">{(settings?.aiAccess ?? "open") === "open" ? tr("settings.ai.openNote") : tr("settings.ai.limitedNote")}</span>
          </div>
          <div className="set-field-block">
            <b>{tr("settings.ai.effort")}</b>
            <span className="muted small">{tr("settings.ai.effortHint")}</span>
            <div className="seg" role="radiogroup" aria-label={tr("settings.ai.effort")}>
              {REASONING_EFFORTS.map((id) => {
                const on = effortOf(settings?.reasoningEffort) === id;
                return <button key={id} role="radio" aria-checked={on} className={on ? "on" : ""} disabled={!settings} onClick={() => void save({ reasoningEffort: id })}>{tr(EFFORT_KEY[id])}</button>;
              })}
            </div>
          </div>
          <AiSettingsToggles settings={settings} save={save} />
          <details className="set-adv">
            <summary>{tr("settings.ai.advanced")}</summary>
            <label className="set-field"><span>{tr("settings.ai.codexPath")}</span><input className="field" placeholder={tr("settings.ai.auto")} defaultValue={settings?.codexPath ?? ""} onBlur={(e) => void save({ codexPath: e.target.value.trim() || undefined })} /></label>
            <ModelField agent="codex" label={tr("settings.ai.codexModel")} placeholder={tr("settings.ai.codexModelPh")} value={settings?.codexModel} onSave={(v) => void save({ codexModel: v })} />
            <label className="set-field"><span>{tr("settings.ai.claudePath")}</span><input className="field" placeholder={tr("settings.ai.auto")} defaultValue={settings?.claudePath ?? ""} onBlur={(e) => void save({ claudePath: e.target.value.trim() || undefined })} /></label>
            <ModelField agent="claude" label={tr("settings.ai.claudeModel")} placeholder={tr("settings.ai.claudeModelPh")} value={settings?.claudeModel} onSave={(v) => void save({ claudeModel: v })} />
          </details>
        </section>
      );
      case "voice": return (
        <section className="set-section">
          <h3>{tr("settings.tab.voice")}</h3>
          <p className="muted small">{tr("settings.voice.hint")}</p>
          {settings ? <VoicePage settings={settings} save={save} onCloud={() => go("cloud")} /> : <div className="skeleton-row" />}
        </section>
      );
      case "music": return (
        <section className="set-section">
          <h3>{tr("settings.music.title")}</h3>
          <p className="muted small">{tr("settings.music.hint")}</p>
          <ul className="folder-list">
            {settings?.musicFolders.map((f) => (
              <li key={f}><I.folder size={14} /><code>{f}</code><button className="icon-btn ghost" aria-label={tr("settings.remove")} title={tr("settings.music.removeTitle")} onClick={() => void save({ musicFolders: settings.musicFolders.filter((x) => x !== f) })}><I.close size={13} /></button></li>
            ))}
          </ul>
          <button className="btn sm" onClick={() => void addMusicFolder()}><I.plus size={14} />{tr("settings.music.add")}</button>
        </section>
      );
      case "local": return <LocalSection />;
      case "skills": return <SkillsPage />;
      case "storage": return <StorageSection />;
      case "cloud": return <CloudSection />;
      case "jianying": return (
        <>
          <ExportFolderSection save={save} />
          <section className="set-section">
            <h3>{tr("settings.export.defaultsTitle")}</h3>
            <p className="muted small">{tr("settings.export.defaultsHint")}</p>
            {settings ? <ExportOptions value={{ ...DEFAULT_EXPORT, ...settings.exportVideo }} onChange={(v) => void save({ exportVideo: v })} /> : <div className="skeleton-row" />}
          </section>
          <JianyingSection />
        </>
      );
      case "keys": return <ShortcutsSection />;
      case "look": return (
        <section className="set-section">
          <h3>{tr("look.title")}</h3>
          <div className="seg" role="radiogroup" aria-label={tr("look.theme")}>
            {(["dark", "light", "system"] as const).map((t) => (
              <button key={t} role="radio" aria-checked={settings?.theme === t} className={settings?.theme === t ? "on" : ""} onClick={() => void save({ theme: t })}>
                {t === "dark" ? tr("look.dark") : t === "light" ? tr("look.light") : tr("look.system")}
              </button>
            ))}
          </div>
          <AccentSettings value={settings?.accent} onSave={(accent) => save({ accent })} />
          <LanguagePick value={settings?.language ?? "system"} onPick={async (language) => { await save({ language }); switchLang(language); }} />
        </section>
      );
    }
  };

  return (
    <Modal title={tr("settings.title")} onClose={onClose} width={820}>
      <div className="set-layout">
        <nav className="set-nav" aria-label={tr("settings.navAria")} role="tablist" aria-orientation="vertical"
          onKeyDown={(e) => {
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const i = TABS.findIndex((x) => x.id === tab);
            const next = TABS[(i + (e.key === "ArrowDown" ? 1 : TABS.length - 1)) % TABS.length]!;
            go(next.id);
            e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
          }}>
          <p className="set-group">{tr("settings.groupGeneral")}<small>{tr("settings.groupGeneralNote")}</small></p>
          {GENERAL.map((t) => {
            const Icon = I[t.icon];
            return <button key={t.id} data-tab={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => go(t.id)}><Icon size={15} />{t.label}</button>;
          })}
          <p className="set-group">{tr("settings.groupWb")}<small>{tr("settings.groupWbNote")}</small></p>
          {WORKBENCH_TABS.map((t) => (
            <button key={t.id} data-tab={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => go(t.id)}>
              <AccentDot workbench={t.workbench} />{t.label}
            </button>
          ))}
        </nav>
        <div className="set-pane" role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>{pane()}</div>
      </div>
    </Modal>
  );
}

/**
 * The settings gear for a workbench header: opens the settings at that workbench's page (its own options and the
 * shared ones it uses). Drop it into the header actions: <SettingsButton workbench="clips" />.
 */
export function SettingsButton({ workbench }: { workbench: WorkbenchId }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="icon-btn" aria-label={tr("settings.title")} title={tr("settings.gearTitle")} onClick={() => setOpen(true)}><I.settings /></button>
      {open && <SettingsDialog tab={`wb:${workbench}`} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The model of a local AI: typed freely (a model the list has not caught up with), offering the same list as the chat
 * dropdown, names only. The value is the one the chat dropdown sets.
 */
function ModelField({ agent, label, placeholder, value, onSave }: { agent: "codex" | "claude"; label: string; placeholder: string; value?: string; onSave: (v: string | undefined) => void }) {
  const [list, setList] = useState<ModelOption[]>([]);
  useEffect(() => { api.models().then((m) => setList(m[agent])).catch(() => {}); }, [agent]);
  const id = `models-${agent}`;
  return (
    <label className="set-field">
      <span>{label}</span>
      <input className="field" list={id} placeholder={placeholder} defaultValue={value ?? ""} key={value ?? ""} onBlur={(e) => onSave(e.target.value.trim() || undefined)} />
      <datalist id={id}>{list.map((o) => <option key={o.id} value={o.id}>{optionLabel(o)}</option>)}</datalist>
    </label>
  );
}

/** 设置 › 外观 › 语言: follow the system or pick one; the page loads again in it. Language names stay in their own language */
function LanguagePick({ value, onPick }: { value: LangPref; onPick: (l: LangPref) => void }) {
  const name = (l: LangPref) => (l === "system" ? tr("look.langSystem") : LANG_NAMES[l]);
  return (
    <div className="set-lang">
      <h3>{tr("look.language")}</h3>
      <div className="seg" role="radiogroup" aria-label={tr("look.language")}>
        {LANG_PREFS.map((l) => (
          <button key={l} role="radio" aria-checked={value === l} className={value === l ? "on" : ""} lang={l === "system" ? undefined : l} onClick={() => { if (l !== value) onPick(l); }}>{name(l)}</button>
        ))}
      </div>
      <p className="muted small">{tr("look.langHint")}</p>
    </div>
  );
}
