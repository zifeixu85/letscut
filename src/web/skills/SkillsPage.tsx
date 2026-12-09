import { useEffect, useRef, useState } from "react";
import { fmt, t, tOr } from "../../core/i18n/index.ts";
import { pathParts } from "../../core/file-names.ts";
import { skillMode, type Finding, type FindingLevel, type SkillEntry, type SkillReview } from "../../core/skills/manifest.ts";
import { RECOMMENDED_SKILLS } from "../../core/skills/recommended.ts";
import { I } from "../components/icons.tsx";
import { Modal } from "../components/Modal.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { OnlineSoundRow } from "../sound/OnlineSoundRow.tsx";
import { skillsApi, type BlenderStatus, type Staged } from "./api.ts";
import { refreshMentions } from "./mention-items.ts";
import "./skills.css";

/**
 * 设置 › 通用 › 「Skills 与插件」: add video Skills (recommended list, a GitHub link, a folder on this Mac) through a
 * review card, switch them on and off, choose 点名才用 / 自动用, and see the Blender plugin. Mounted by SettingsDialog
 * (S1); the review card is also the chat's install card (SkillChatCards.tsx).
 */

const level = (l: FindingLevel): { label: string; tip: string } => ({
  green: { label: t("skills.level.green"), tip: t("skills.level.greenTip") },
  yellow: { label: t("skills.level.yellow"), tip: t("skills.level.yellowTip") },
  red: { label: t("skills.level.red"), tip: t("skills.level.redTip") },
})[l];

const kb = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function sourceLabel(s: SkillEntry["source"]): string {
  if (s.kind === "folder") return pathParts(s.url).slice(-2).join("/");
  const m = /github\.com\/([^/]+\/[^/]+)/.exec(s.url);
  return `${m?.[1] ?? "GitHub"}${s.commit ? ` @${s.commit.slice(0, 7)}` : ""}`;
}

function Findings({ list }: { list: Finding[] }) {
  return (
    <ul className="sk-findings">
      {list.map((f) => (
        <li key={`${f.code}${f.text}`} className={`sk-finding ${f.level}`} title={f.files?.length ? t("skills.findingFiles", { files: fmt.list(f.files) }) : undefined}>
          <span className={`sk-dot ${f.level}`} aria-hidden="true" />{f.text}
        </li>
      ))}
    </ul>
  );
}

function Badges({ review }: { review: SkillReview }) {
  return (
    <span className="sk-badges">
      <span className={`sk-badge ${review.level}`} title={level(review.level).tip}>{level(review.level).label}</span>
      {review.kind === "scripts" && <span className="sk-badge" title={t("skills.withScriptsTip", { n: review.scripts.length })}>{t("skills.withScripts")}</span>}
      <span className={`sk-badge ${review.license.commercial === "yes" ? "" : "yellow"}`} title={review.license.commercial === "yes" ? t("skills.licenseYes") : review.license.commercial === "no" ? t("skills.licenseNo") : t("skills.licensePersonal")}>{review.license.name}</span>
    </span>
  );
}

/** The card shown before anything is installed: what each Skill in the source is and what the review found. */
export function ReviewCard({ staged, onDone }: { staged: Staged; onDone: (installed: SkillEntry[] | null) => void }) {
  const [pick, setPick] = useState<string[]>(() => (staged.candidates.length === 1 ? [staged.candidates[0]!.dir] : []));
  const [busy, setBusy] = useState(false);
  const toast = useEditor((s) => s.toast);
  const toggle = (dir: string) => setPick((p) => (p.includes(dir) ? p.filter((x) => x !== dir) : [...p, dir]));
  const install = async (enable: boolean) => {
    setBusy(true);
    try {
      const r = await skillsApi.install(staged.stagingId, pick, enable);
      toast({ tone: "ok", text: enable ? t("skills.installedOn", { n: r.installed.length, id: r.installed[0]!.id }) : t("skills.installedOff", { n: r.installed.length }) });
      refreshMentions();
      onDone(r.installed);
    } catch (e) { toast({ tone: "error", text: errText(e) }); setBusy(false); }
  };
  const cancel = () => { void skillsApi.discard(staged.stagingId).catch(() => {}); onDone(null); };
  const risky = staged.candidates.filter((c) => pick.includes(c.dir)).some((c) => c.review.level === "red");
  return (
    <div className="sk-review" role="group" aria-label={t("skills.reviewAria")}>
      <header className="sk-review-head">
        <b>{staged.candidates.length > 1 ? t("skills.reviewMany", { n: staged.candidates.length }) : t("skills.reviewOne")}</b>
        <small className="muted" data-user-content>{staged.source.kind === "github" ? `GitHub · ${sourceLabel(staged.source)}` : staged.source.url}</small>
      </header>
      <ul className="sk-cands">
        {staged.candidates.map((c) => (
          <li key={c.dir} className={`sk-cand ${pick.includes(c.dir) ? "on" : ""}`}>
            <label className="sk-cand-top" title={t("skills.pickTip")}>
              {staged.candidates.length > 1 && <input type="checkbox" checked={pick.includes(c.dir)} onChange={() => toggle(c.dir)} />}
              <span className="sk-cand-name"><b data-user-content>{c.name}</b><Badges review={c.review} /></span>
            </label>
            {c.description && <p className="sk-desc" data-user-content>{c.description}</p>}
            <Findings list={c.review.findings} />
            <small className="muted">{t("skills.reviewFiles", { n: c.review.files, size: kb(c.review.bytes) })}</small>
          </li>
        ))}
      </ul>
      {risky && <p className="sk-warn small">{t("skills.riskNote")}</p>}
      <footer className="sk-review-foot">
        <button className="btn sm ghost" onClick={cancel} disabled={busy} title={t("skills.discardTip")}>{t("common.cancel")}</button>
        <span className="grow" />
        <button className="btn sm" onClick={() => void install(false)} disabled={busy || !pick.length} title={t("skills.installOffTip")}>{t("skills.installOff")}</button>
        <button className="btn sm primary" onClick={() => void install(true)} disabled={busy || !pick.length} title={t("skills.installOnTip")}>{t("skills.installOn")}</button>
      </footer>
    </div>
  );
}

/** ⋯ menu of one installed Skill. */
function RowMenu({ s, onView, onChanged }: { s: SkillEntry; onView: () => void; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const toast = useEditor((st) => st.toast);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("mousedown", close);
    return () => removeEventListener("mousedown", close);
  }, [open]);
  const act = (f: () => Promise<unknown>) => { setOpen(false); void f().then(onChanged, (e) => toast({ tone: "error", text: errText(e) })); };
  return (
    <div className="sk-menu" ref={ref}>
      <button className="icon-btn ghost" aria-label={t("skills.more")} title={t("skills.moreTip")} aria-expanded={open} onClick={() => setOpen((o) => !o)}><I.more /></button>
      {open && (
        <div className="sk-menu-pop" role="menu">
          <button role="menuitem" onClick={() => { setOpen(false); onView(); }} title={t("skills.viewTextTip")}>{t("skills.viewText")}</button>
          {s.enabled && (
            <button role="menuitem" onClick={() => act(() => skillsApi.update(s.id, { mode: skillMode(s) === "auto" ? "named" : "auto" }))}
              title={skillMode(s) === "auto" ? t("skills.toNamedTip") : t("skills.toAutoTip")}>
              {skillMode(s) === "auto" ? t("skills.toNamed") : t("skills.toAuto")}
            </button>
          )}
          {s.review.kind === "scripts" && (
            <button role="menuitem" onClick={() => act(() => skillsApi.update(s.id, { scripts: !s.scripts }))} title={s.scripts ? t("skills.scriptsOffTip") : t("skills.scriptsOnTip")}>
              {s.scripts ? t("skills.scriptsOff") : t("skills.scriptsOn")}
            </button>
          )}
          <button role="menuitem" className="danger" onClick={() => act(() => skillsApi.remove(s.id))} title={t("skills.removeTip")}>{t("skills.remove")}</button>
        </div>
      )}
    </div>
  );
}

function SkillRow({ s, onChanged, onView }: { s: SkillEntry; onChanged: () => void; onView: () => void }) {
  const toast = useEditor((st) => st.toast);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try { await skillsApi.update(s.id, { enabled: !s.enabled }); refreshMentions(); onChanged(); } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <li className={`sk-row ${s.enabled ? "on" : ""} ${s.tampered ? "tampered" : ""}`}>
      <span className={`sk-dot ${s.review.level}`} aria-hidden="true" />
      <span className="sk-row-text">
        <span className="sk-row-name">
          <b title={s.name} data-user-content>{s.name}</b><Badges review={s.review} />
          {s.enabled && <span className={`sk-badge ${skillMode(s) === "auto" ? "auto" : ""}`} title={skillMode(s) === "auto" ? t("skills.badgeAutoTip") : t("skills.badgeNamedTip", { id: s.id })}>{skillMode(s) === "auto" ? t("skills.badgeAuto") : t("skills.badgeNamed", { id: s.id })}</span>}
        </span>
        <small className="sk-desc muted" title={s.description} data-user-content={s.tampered ? undefined : ""}>{s.tampered ? t("skills.tampered") : s.description || t("skills.noDescription")}</small>
        <small className="sk-src muted" title={s.source.url}>{sourceLabel(s.source)}{s.scripts ? ` · ${t("skills.scriptsAllowed")}` : ""}</small>
      </span>
      <input type="checkbox" className="switch" checked={s.enabled} disabled={busy || s.tampered} onChange={() => void flip()} aria-label={t(s.enabled ? "skills.switchOffAria" : "skills.switchOnAria", { name: s.name })} title={s.enabled ? t("skills.switchOnTip") : t("skills.switchOffTip")} />
      <RowMenu s={s} onChanged={onChanged} onView={onView} />
    </li>
  );
}

function BlenderRow({ st }: { st: BlenderStatus | null }) {
  return (
    <li className="sk-row plugin">
      <span className={`dot ${st?.installed ? "ok" : "warn"}`} aria-hidden="true" />
      <span className="sk-row-text">
        <span className="sk-row-name"><b>Blender</b><span className="sk-badges"><span className="sk-badge" title={t("skills.blenderOwnTip")}>{t("skills.blenderOwn")}</span></span></span>
        <small className="sk-desc muted">
          {!st ? t("skills.blenderChecking") : st.installed ? t("skills.blenderFound", { version: st.version ?? "" }) : t("skills.blenderMissing")}
        </small>
        {st?.installed ? <small className="sk-src muted" title={st.path} data-user-content>{st.path}</small> : st && <a className="sk-src small" href={st.download} target="_blank" rel="noreferrer">blender.org/download</a>}
      </span>
    </li>
  );
}

export function SkillsPage() {
  const [skills, setSkills] = useState<SkillEntry[] | null>(null);
  const [blender, setBlender] = useState<BlenderStatus | null>(null);
  const [source, setSource] = useState("");
  const [checking, setChecking] = useState(false);
  const [staged, setStaged] = useState<Staged | null>(null);
  const [viewing, setViewing] = useState<{ s: SkillEntry; text: string } | null>(null);
  const toast = useEditor((s) => s.toast);
  const load = () => skillsApi.list().then((r) => { setSkills(r.skills); setBlender(r.blender); }).catch((e) => toast({ tone: "error", text: errText(e) }));
  useEffect(() => { void load(); }, []);

  const inspect = async (src: string) => {
    const s = src.trim();
    if (!s) return;
    setChecking(true);
    try { setStaged(await skillsApi.inspect(s)); setSource(""); } catch (e) { toast({ tone: "error", text: errText(e) }); } finally { setChecking(false); }
  };
  const pickFolder = async () => {
    try { const r = await skillsApi.pickFolder(); if (r.paths[0]) void inspect(r.paths[0]); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const view = async (s: SkillEntry) => {
    try { setViewing({ s, text: (await skillsApi.text(s.id)).text }); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const installed = (url: string) => (skills ?? []).some((s) => s.source.url === url || s.source.url.startsWith(`${url}/`));
  const on = skills?.filter((s) => s.enabled).length ?? 0;

  return (
    <>
      <section className="set-section sk-page">
        <h3>Skills</h3>
        <p className="muted small">{t("skills.intro")}</p>

        {staged ? <ReviewCard staged={staged} onDone={(installed) => { setStaged(null); if (installed) void load(); }} /> : (
          <div className="sk-add">
            <div className="sk-add-row">
              <input className="field" placeholder={t("skills.sourcePlaceholder")} value={source} spellCheck={false} disabled={checking}
                onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void inspect(source); }} />
              <button className="btn sm" onClick={() => void pickFolder()} disabled={checking} title={t("skills.pickFolderTip")}><I.folder size={14} />{t("skills.pickFolder")}</button>
              <button className="btn sm primary" onClick={() => void inspect(source)} disabled={checking || !source.trim()} title={t("skills.checkTip")}>{checking ? t("skills.checking") : t("skills.check")}</button>
            </div>
            <div className="sk-recs" aria-label={t("skills.recommended")}>
              <small className="muted">{t("skills.recommendedLabel")}</small>
              {RECOMMENDED_SKILLS.map((r) => (
                <button key={r.url} className={`sk-chip ${installed(r.url) ? "done" : ""}`} disabled={checking} onClick={() => void inspect(r.url)} title={t("skills.chipTip", { what: tOr(`catalog.skill.${r.id}.what`, r.what), use: tOr(`catalog.skill.${r.id}.use`, r.use), license: r.license })}>{tOr(`catalog.skill.${r.id}.name`, r.name)}</button>
              ))}
            </div>
          </div>
        )}

        <div className="sk-list-head small muted">{skills ? (skills.length ? t("skills.listHead", { n: skills.length, on }) : "") : ""}</div>
        <ul className="sk-list">
          {!skills ? <li className="skeleton-row" /> : skills.length ? skills.map((s) => <SkillRow key={s.id} s={s} onChanged={() => void load()} onView={() => void view(s)} />) : (
            <li className="sk-empty muted small">{t("skills.empty")}</li>
          )}
        </ul>
      </section>

      <section className="set-section sk-page">
        <h3>{t("skills.pluginsTitle")}</h3>
        <p className="muted small">{t("skills.pluginsIntro")}</p>
        <ul className="sk-list"><BlenderRow st={blender} /><OnlineSoundRow /></ul>
      </section>

      {viewing && (
        <Modal title={viewing.s.name} width={680} onClose={() => setViewing(null)}>
          <div className="sk-view">
            <Badges review={viewing.s.review} />
            <Findings list={viewing.s.review.findings} />
            <pre className="sk-md">{viewing.text}</pre>
          </div>
        </Modal>
      )}
    </>
  );
}
