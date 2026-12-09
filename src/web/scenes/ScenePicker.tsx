import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { templateById } from "../../core/captions.ts";
import { ASPECT_LABEL, SCENE_GROUPS, SCENES, sceneById, sceneQuestions, type Scene, type SceneGroup } from "../../core/scenes.ts";
import { MUSIC_STYLES, SFX_TYPES, VISUAL_STYLES } from "../../core/styles.ts";
import { I } from "../components/icons.tsx";
import { named } from "../lib/catalog.ts";
import { useEditor } from "../lib/store.ts";
import { ScenePreview } from "./ScenePreview.tsx";

export interface ScenePickerProps {
  /** where the picker is used: starting a project, or inside the editor */
  context: "home" | "editor";
  current?: string | null;
  recommended?: Array<{ id: string; reason: string }>;
  /** open this scene's details right away */
  initial?: string;
  onPick: (scene: Scene) => void | Promise<void>;
  /** hand the choice to the AI (optionally with a scene to plan around) */
  onAskAi?: (scene?: Scene) => void;
  onClose: () => void;
}

type Filter = "all" | "fit" | SceneGroup;

const musicName = (id: string) => MUSIC_STYLES.find((m) => m.id === id)?.name ?? id;
const visualStyle = (id: string) => { const v = VISUAL_STYLES.find((x) => x.id === id); return v ? named("visual", v) : undefined; };
const visualName = (id: string) => visualStyle(id)?.name ?? id;
const tplText = (id: string) => named("tpl", templateById(id));
const groupColor = (g: SceneGroup) => SCENE_GROUPS.find((x) => x.id === g)?.color ?? "var(--accent)";

export function SceneCard({ scene, on, rec, current, onOpen }: { scene: Scene; on: boolean; rec?: string; current: boolean; onOpen: () => void }) {
  const [hover, setHover] = useState(false);
  return (
    <button className={`sc-card ${on ? "on" : ""}`} onClick={onOpen} onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
      title={t("editor.scenes.cardTip", { name: scene.name, when: scene.when })} aria-pressed={on} style={{ ["--sc-group" as string]: groupColor(scene.group) }}>
      <span className="sc-stage">
        <ScenePreview scene={scene} playing={hover || on} />
        {current && <em className="sc-badge cur"><I.check size={11} />{t("editor.scenes.inUse")}</em>}
        {!current && rec && <em className="sc-badge rec"><I.sparkle size={11} />{t("editor.scenes.fits")}</em>}
        <span className="sc-aspect">{ASPECT_LABEL[scene.aspect]}</span>
      </span>
      <span className="sc-body">
        <span className="sc-name">{scene.name}<i>{scene.group}</i></span>
        <span className="sc-pitch">{scene.pitch}</span>
        <span className="sc-recipe"><span>{t("editor.scenes.recipeCaption", { name: tplText(scene.caption).name })}</span><span>{t("editor.scenes.recipeMusic", { name: musicName(scene.music) })}</span></span>
      </span>
    </button>
  );
}

function Detail({ scene, context, current, onPick, onAskAi, onClose }: { scene: Scene; context: "home" | "editor"; current: boolean; onPick: () => void; onAskAi?: () => void; onClose: () => void }) {
  const toast = useEditor((s) => s.toast);
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => toast({ tone: "ok", text: t("editor.scenes.copied", { text }) })).catch(() => {});
  };
  const sfx = scene.sfx.map((id) => SFX_TYPES.find((x) => x.id === id)?.name ?? id);
  return (
    <aside className="sc-detail" aria-label={t("editor.scenes.detailAria", { name: scene.name })} style={{ ["--sc-group" as string]: groupColor(scene.group) }}>
      <div className="sc-detail-scroll">
        <div className="sc-hero"><ScenePreview scene={scene} playing size="hero" /></div>
        <header className="sc-detail-head">
          <span className="sc-kicker">{scene.group} · {ASPECT_LABEL[scene.aspect]} · {scene.length}</span>
          <h3>{scene.name}</h3>
          <p className="sc-detail-pitch">{scene.pitch}</p>
          <p className="sc-when"><b>{t("editor.scenes.when")}</b>{scene.when}</p>
          <button className="icon-btn ghost sc-detail-close" aria-label={t("editor.scenes.collapse")} title={t("editor.scenes.collapse")} onClick={onClose}><I.close size={15} /></button>
        </header>
        <section className="sc-block">
          <h4><I.film size={13} />{t("editor.scenes.shoot")}</h4>
          <dl>
            <dt>{t("editor.scenes.camera")}</dt><dd>{scene.shoot.camera}</dd>
            <dt>{t("editor.scenes.light")}</dt><dd>{scene.shoot.light}</dd>
            <dt>{t("editor.scenes.script")}</dt><dd>{scene.shoot.script}</dd>
          </dl>
        </section>
        <section className="sc-block">
          <h4><I.scissors size={13} />{t("editor.scenes.edit")}</h4>
          <dl>
            <dt>{t("editor.scenes.pace")}</dt><dd>{scene.edit.pace}</dd>
            <dt>{t("editor.scenes.cuts")}</dt><dd>{scene.edit.cuts}</dd>
            <dt>{t("editor.scenes.packaging")}</dt><dd>{scene.edit.packaging}</dd>
          </dl>
        </section>
        <section className="sc-block">
          <h4><I.wand size={13} />{t("editor.scenes.recipe")} <span className="muted small">{t("editor.scenes.recipeHint")}</span></h4>
          <div className="sc-recipe-grid">
            <span title={t("editor.scenes.captionTemplateTip", { hint: tplText(scene.caption).hint })}><em>{t("editor.scenes.captionLabel")}</em>{tplText(scene.caption).name}</span>
            <span title={t("editor.scenes.visualStyleTip", { hint: visualStyle(scene.visual)?.hint ?? "" })}><em>{t("editor.scenes.visualLabel")}</em>{visualName(scene.visual)}</span>
            <span title={t("editor.scenes.musicTip", { hint: MUSIC_STYLES.find((m) => m.id === scene.music)?.hint ?? "" })}><em>{t("editor.scenes.musicLabel")}</em>{musicName(scene.music)}</span>
            <span title={t("editor.scenes.sfxTip", { names: sfx })}><em>{t("editor.scenes.sfxLabel")}</em>{sfx.slice(0, 3).join(" · ")}</span>
          </div>
          <div className="sc-tags">{scene.elements.map((e) => <span key={e}>{e}</span>)}</div>
        </section>
        <section className="sc-block">
          <h4><I.search size={13} />{t("editor.scenes.inspiration")} <span className="muted small">{t("editor.scenes.inspirationHint")}</span></h4>
          <div className="sc-tags link">{scene.inspiration.map((k) => <button key={k} title={t("editor.scenes.copyTerm", { term: k })} onClick={() => copy(k)}>{k}</button>)}</div>
        </section>
        <section className="sc-block">
          <h4><I.sparkle size={13} />{t("editor.scenes.aiAsks")}</h4>
          <ol className="sc-asks">{sceneQuestions(scene).map((q) => <li key={q.question}><b>{t("editor.scenes.question", { q: q.question })}</b><span>{q.options.map((o, i) => <em key={o} className={i === 0 ? "rec" : ""}>{i === 0 ? t("editor.scenes.recommendedOption", { option: o }) : o}</em>)}</span></li>)}</ol>
          <p className="muted small">{t("editor.scenes.sampleFirst")}</p>
        </section>
      </div>
      <footer className="sc-cta">
        <button className="btn primary lg" onClick={onPick} title={context === "home" ? t("editor.scenes.pickHomeTip") : t("editor.scenes.pickEditorTip")}>
          {current ? <><I.check size={16} />{t("editor.scenes.keep")}</> : context === "home" ? <><I.plus size={16} />{t("editor.scenes.startWith")}</> : <><I.check size={16} />{t("editor.scenes.useHere")}</>}
        </button>
        {onAskAi && <button className="btn ai lg" onClick={onAskAi} title={t("editor.scenes.askAiTip")}><I.sparkle size={15} />{t("editor.scenes.askAi")}</button>}
      </footer>
    </aside>
  );
}

/** The scene-style library: category rail, live-preview gallery, detail drawer with shooting/editing tips. */
export function ScenePicker({ context, current, recommended = [], initial, onPick, onAskAi, onClose }: ScenePickerProps) {
  const [filter, setFilter] = useState<Filter>(recommended.length ? "fit" : "all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const rec = useMemo(() => new Map(recommended.map((r) => [r.id, r.reason])), [recommended]);
  const openScene = sceneById(open);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (open) setOpen(null); else onClose();
    };
    addEventListener("keydown", key, true);
    return () => removeEventListener("keydown", key, true);
  }, [open, onClose]);

  const term = q.trim();
  const match = (s: Scene) => !term || [s.name, s.pitch, s.when, s.group, ...s.inspiration, ...s.elements].some((x) => x.includes(term));
  const visible = SCENES.filter((s) => match(s) && (filter === "all" || (filter === "fit" ? rec.has(s.id) : s.group === filter)));
  const groups = filter === "all" && !term ? SCENE_GROUPS.map((g) => ({ ...g, scenes: visible.filter((s) => s.group === g.id) })).filter((g) => g.scenes.length) : [{ id: null, hint: "", color: "", scenes: filter === "fit" ? [...visible].sort((a, b) => [...rec.keys()].indexOf(a.id) - [...rec.keys()].indexOf(b.id)) : visible }];

  const pick = async (s: Scene) => {
    setBusy(true);
    try { await onPick(s); } finally { setBusy(false); }
  };

  return (
    <div className="sc-overlay" role="dialog" aria-modal="true" aria-label={t("editor.scenes.library")} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`sc-modal ${openScene ? "with-detail" : ""} ${busy ? "busy" : ""}`}>
        <header className="sc-head">
          <div className="sc-title">
            <h2>{t("editor.scenes.title")}</h2>
            <p>{t("editor.scenes.lede")}</p>
          </div>
          <label className="search sc-search" title={t("editor.scenes.searchTip")}>
            <I.search size={14} />
            <input ref={searchRef} placeholder={t("editor.scenes.searchPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {onAskAi && <button className="btn ai" onClick={() => onAskAi()} title={t("editor.scenes.helpPickTip")}><I.sparkle size={14} />{t("editor.scenes.helpPick")}</button>}
          <button className="icon-btn ghost" aria-label={t("editor.scenes.closeLibrary")} title={t("common.closeEsc")} onClick={onClose}><I.close /></button>
        </header>
        <div className="sc-body-grid">
          <nav className="sc-rail" aria-label={t("editor.scenes.categories")}>
            <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")} title={t("editor.scenes.allTip")}><i style={{ background: "var(--text-3)" }} /><b>{t("editor.scenes.all")}</b><em>{SCENES.length}</em></button>
            {recommended.length > 0 && <button className={filter === "fit" ? "on" : ""} onClick={() => setFilter("fit")} title={t("editor.scenes.fitTip")}><i className="fit"><I.sparkle size={10} /></i><b>{t("editor.scenes.fits")}</b><em>{recommended.length}</em></button>}
            <div className="sc-rail-sep" />
            {SCENE_GROUPS.map((g) => (
              <button key={g.id} className={filter === g.id ? "on" : ""} onClick={() => setFilter(g.id)} title={t("editor.scenes.groupTip", { name: g.id, hint: g.hint })}>
                <i style={{ background: g.color }} /><b>{g.id}</b><em>{SCENES.filter((s) => s.group === g.id).length}</em><span>{g.hint}</span>
              </button>
            ))}
          </nav>
          <div className="sc-gallery">
            {visible.length === 0 ? (
              <div className="sc-empty"><I.search size={22} /><strong>{t("editor.scenes.noneFound", { term })}</strong><span className="muted small">{t("editor.scenes.noneFoundHint")}</span><button className="btn sm" onClick={() => { setQ(""); setFilter("all"); searchRef.current?.focus(); }}>{t("editor.scenes.clearSearch")}</button></div>
            ) : groups.map((g) => (
              <section key={g.id ?? "list"} className="sc-section">
                {g.id && <h3 style={{ ["--sc-group" as string]: g.color }}><i />{g.id}<span>{g.hint}</span></h3>}
                <div className="sc-grid">
                  {g.scenes.map((s) => <SceneCard key={s.id} scene={s} on={open === s.id} rec={rec.get(s.id)} current={current === s.id} onOpen={() => setOpen(open === s.id ? null : s.id)} />)}
                </div>
              </section>
            ))}
          </div>
          {openScene && <Detail scene={openScene} context={context} current={current === openScene.id} onPick={() => void pick(openScene)} onAskAi={onAskAi && (() => onAskAi(openScene))} onClose={() => setOpen(null)} />}
        </div>
      </div>
    </div>
  );
}
