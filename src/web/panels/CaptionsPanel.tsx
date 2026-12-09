import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CAPTION_FONTS, CAPTION_TEMPLATES, fontName, followsTemplateFont, isRtl, LANGUAGES, templateById, type CaptionFontOption, type CaptionTemplate, fontsFor, secondLineScale, type Script, scriptOf, fontGaps } from "../../core/captions.ts";
import { lang as uiLang, t as tx } from "../../core/i18n/index.ts";
import { captionChars } from "../../core/caption-lines.ts";
import { TextStyle, type Clip, type TextStylePatch, type Project } from "../../core/model.ts";
import type { OpInput } from "../../core/ops.ts";
import { CaptionView } from "../captions/CaptionView.tsx";
import { captionNeighbours, joinText, mergeCaptionOps, splitCaptionOps } from "../captions/edit.ts";
import { holdSummary } from "../captions/hold.ts";
import { lineOptions, projectScripts, setBottom, setTop, twoLines } from "../captions/lines.ts";
import { uiLangName, uiScriptName } from "../captions/names.ts";
import { boldParts } from "../captions/rich.tsx";
import { I } from "../components/icons.tsx";
import { named } from "../lib/catalog.ts";
import { api, type CaptionAdvice } from "../lib/api.ts";
import { errText, tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";

/** the sample line's word timings; a sample of another length shares the same span evenly */
const SAMPLE_TIMES = [[0, 300_000], [300_000, 300_000], [600_000, 260_000], [860_000, 700_000]] as const;
function sampleWords(words: string[]): NonNullable<Clip["words"]> {
  if (words.length === SAMPLE_TIMES.length) return words.map((text, i) => ({ t: SAMPLE_TIMES[i]![0], d: SAMPLE_TIMES[i]![1], text }));
  const d = Math.round(1_560_000 / Math.max(1, words.length));
  return words.map((text, i) => ({ t: i * d, d, text }));
}
/** the sample captions are in the interface language, drawn in that language's fonts */
const SAMPLE_LANG = uiLang() === "zh" ? "zh" : "en";
const SAMPLE: Clip = {
  id: "sample", start: 0, duration: 2_300_000, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: tx("editor.captions.sample.text"), keywords: [tx("editor.captions.sample.keyword")],
  words: sampleWords(tx("editor.captions.sample.words").split("|")),
};
const LOOP = 2_900_000;
/** the templates' category ids (data, matched against `CaptionTemplate.category`) and the words shown for them */
const CATEGORIES = [["基础", "editor.captions.category.basic"], ["逐词", "editor.captions.category.perWord"], ["综艺", "editor.captions.category.variety"], ["知识", "editor.captions.category.knowledge"], ["电影", "editor.captions.category.film"]] as const;
const EMPHASIS_SAMPLE: Clip = { ...SAMPLE, id: "emphasis-sample", text: tx("editor.captions.sample.emphasis"), keywords: [tx("editor.captions.sample.emphasisKeyword")], words: undefined, duration: 2_000_000 };
/** a template's name and hint in the interface language */
const tplText = (x: CaptionTemplate): CaptionTemplate => named("tpl", x);

/** How the current template shows emphasis, in words. */
function emphasisLook(t: CaptionTemplate): string {
  const fx = t.keyword.fx;
  if (fx) return tx(`editor.captions.emph.${fx}`);
  if (t.word === "marker") return tx("editor.captions.emph.marker");
  if (t.word === "underline") return tx("editor.captions.emph.underline");
  if (t.word === "emphasis") return tx("editor.captions.emph.serifItalic");
  return tx(t.keyword.scale > 1.05 ? "editor.captions.emph.colorGrow" : "editor.captions.emph.color");
}

/** Looping preview of the template's emphasis on a sample line. */
function EmphasisSample({ tpl }: { tpl: CaptionTemplate }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (now - last > 33) { last = now; setT(Math.min(EMPHASIS_SAMPLE.duration - 1, ((now - t0) * 1000) % 2_600_000)); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <FitStage><CaptionView clip={EMPHASIS_SAMPLE} tpl={tpl} style={TextStyle.parse(tpl.style)} lines={["src"]} sourceLang={SAMPLE_LANG} t={t} px={18} /></FitStage>;
}

/** Keywords of one caption line: remove with ×, add by selecting text in the line. */
function LineKeywords({ clip, pending, onChange }: { clip: Clip; pending: string | null; onChange: (keywords: string[], label: string) => void }) {
  const kws = clip.keywords ?? [];
  if (!kws.length && !pending) return null;
  return (
    <span className="cap-kw">
      {kws.map((k) => <em key={k} data-user-content>{k}<button aria-label={tx("editor.captions.removeKeyword", { k })} title={tx("editor.captions.removeKeyword", { k })} onMouseDown={(e) => e.preventDefault()} onClick={() => onChange(kws.filter((x) => x !== k), tx("editor.captions.removeKeywordUndo"))}><I.close size={9} /></button></em>)}
      {pending && !kws.includes(pending) && kws.length < 4 && (
        <button className="kw-add" data-user-content onMouseDown={(e) => e.preventDefault()} onClick={() => onChange([...kws, pending], tx("editor.captions.markKeywordUndo"))} title={tx("editor.captions.markKeywordTip", { k: pending })}><I.sparkle size={10} />{tx("editor.captions.markKeyword", { k: pending })}</button>
      )}
    </span>
  );
}

let installed: CaptionFontOption[] | null = null;
/** Caption fonts usable here: bundled ones, plus system fonts that are actually installed. */
function installedFonts(): CaptionFontOption[] {
  if (installed) return installed;
  const ctx = document.createElement("canvas").getContext("2d");
  const sample = "字幕永和九年AaBb123";
  const width = (font: string) => { if (!ctx) return 0; ctx.font = `48px ${font}`; return ctx.measureText(sample).width; };
  const mono = width("monospace");
  const serif = width("serif");
  installed = CAPTION_FONTS.filter((f) => f.bundled || width(`"${f.family}", monospace`) !== mono || width(`"${f.family}", serif`) !== serif);
  return installed;
}

/** The project once an edit after version `v0` has come back over the socket (or as it is after a few seconds). */
function projectAfter(v0: number): Promise<Project> {
  return new Promise((done) => {
    const now = () => useEditor.getState().project;
    const ready = now();
    if (ready && ready.version > v0) { done(ready); return; }
    const stop = useEditor.subscribe((st) => {
      if (!st.project || st.project.version <= v0) return;
      stop();
      clearTimeout(timer);
      done(st.project);
    });
    const timer = setTimeout(() => { stop(); done(now()!); }, 3000);
  });
}

/** Second-line sizes offered against the first (the project's own value is added when it is another). */
const SECOND_SCALES = [0.5, 0.62, 0.75, 0.9, 1];
const TEMPLATE_FONT_NAME = { sans: "思源黑体", rounded: "圆体", serif: "思源宋体", hand: "手札体" } as const;
/** A Western line under a template whose Chinese font is a Mac one: the bundled font it is drawn in (CaptionView LATIN). */
const LATIN_TEMPLATE_FONT_NAME = { sans: "Noto Sans", rounded: "Nunito", serif: "Playfair Display", hand: "Caveat" } as const;

/** Font choice for one writing system: follow the template, or pick a font that has its letters (each shown in its own face). */
function FontPicker({ script, langs, value, template, onPick }: { script: Script; langs: readonly string[]; value: string | undefined; template: CaptionTemplate; onPick: (family: string, name: string) => void }) {
  const fonts = useMemo(() => installedFonts().filter((f) => fontsFor(script).includes(f)), [script]);
  const auto = followsTemplateFont(value);
  const label = tx("editor.captions.scriptFont", { script: uiScriptName(script) });
  const templateName = (script === "han" ? TEMPLATE_FONT_NAME : LATIN_TEMPLATE_FONT_NAME)[template.look.font];
  return (
    <div className="font-pick">
      <span className="font-pick-label">{label} <b>{auto ? tx("editor.captions.followTemplateNamed", { name: templateName }) : fontName(value!)}</b></span>
      <div className="font-grid" role="radiogroup" aria-label={label}>
        <button role="radio" aria-checked={auto} className={auto ? "on" : ""} onClick={() => onPick("auto", tx("editor.captions.followTemplate"))}>{tx("editor.captions.followTemplate")}</button>
        {fonts.map((f) => {
          // a font without some of the project's letters still works: those lines fall back to the template's font
          const gaps = fontGaps(f, langs);
          const tip = gaps.length ? tx("editor.captions.fontGaps", { langs: gaps.map(uiLangName) }) : undefined;
          return <button key={f.family} role="radio" aria-checked={value === f.family} className={`${value === f.family ? "on" : ""} ${gaps.length ? "gap" : ""}`} title={tip} style={{ fontFamily: `"${f.family}", var(--font-ui)` }} onClick={() => onPick(f.family, f.name)}>{f.name}</button>;
        })}
      </div>
    </div>
  );
}

/** Scales a sample down to fit its tile. */
function FitStage({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [k, setK] = useState(1);
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!stage) return;
    const measure = () => {
      const cv = stage.querySelector<HTMLElement>(".cv");
      if (!cv) return;
      const avail = stage.clientWidth - 14;
      setK(cv.offsetWidth > avail ? avail / cv.offsetWidth : 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);
  return <span className="tpl-stage" ref={ref}><span className="tpl-fit" style={{ transform: k < 1 ? `scale(${k.toFixed(3)})` : undefined }}>{children}</span></span>;
}

/** Template gallery with live, looping samples drawn by the real caption renderer. */
function TemplateGallery({ current, onPick }: { current: string; onPick: (t: CaptionTemplate) => void }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (now - last > 33) { last = now; setT(((now - t0) * 1000) % LOOP); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  const sampleT = Math.min(t, SAMPLE.duration - 1);
  return (
    <>
      {CATEGORIES.map(([cat, catKey]) => (
        <div key={cat} className="tpl-group">
          <h4>{tx(catKey)}</h4>
          <div className="tpl-grid">
            {CAPTION_TEMPLATES.filter((x) => x.category === cat).map((x) => (
              <button key={x.id} className={`tpl ${x.id === current ? "on" : ""}`} aria-pressed={x.id === current} title={tplText(x).hint} onClick={() => onPick(x)}>
                <FitStage>
                  <CaptionView clip={SAMPLE} tpl={x} style={TextStyle.parse(x.style)} lines={["src"]} sourceLang={SAMPLE_LANG} t={sampleT} px={Math.round(17 * ((x.style.size ?? 60) / 64))} />
                </FitStage>
                <span className="tpl-name">{tplText(x).name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function Section({ title, summary, open, onToggle, children }: { title: string; summary?: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <section className={`cap-section fold ${open ? "open" : ""}`}>
      <button className="fold-head" aria-expanded={open} onClick={onToggle}>
        <span className="fold-title">{title}</span>
        {summary && <span className="fold-summary">{summary}</span>}
        <I.back size={14} className="fold-chevron" />
      </button>
      {open && <div className="fold-body">{children}</div>}
    </section>
  );
}

export function CaptionsPanel() {
  const project = useEditor((s) => s.project)!;
  const edit = useEditor((s) => s.edit);
  const seek = useEditor((s) => s.seek);
  const select = useEditor((s) => s.select);
  const playhead = useEditor((s) => s.playhead);
  const jobs = useEditor((s) => s.jobs);
  const toast = useEditor((s) => s.toast);
  const [open, setOpen] = useState<Record<string, boolean>>({ template: false, emphasis: true, tune: false, lang: false });
  const [fontScript, setFontScript] = useState<Script | null>(null);
  const [selected, setSelected] = useState<{ id: string; text: string } | null>(null);
  const emphasisMode = useEditor((s) => s.meta.emphasis);
  // a line holds 16 characters in landscape, 12 in portrait, unless changed here
  const [maxChars, setMaxChars] = useState(() => captionChars(project.settings));
  const st = project.settings.captionStyle;
  const tpl = templateById(project.settings.captionTemplate);
  const shown = tplText(tpl);
  const caps = project.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips);
  // re-split lines keep the keywords they still say; a translation belongs to the old line, so say how many to redo
  const regenerate = async () => {
    const translated = caps.filter((c) => c.translations && Object.keys(c.translations).length).length;
    await edit([{ type: "generateCaptions", maxChars }], tx("editor.captions.regenerateUndo"));
    const after = useEditor.getState().project?.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips) ?? [];
    const lost = translated - after.filter((c) => c.translations && Object.keys(c.translations).length).length;
    if (lost > 0) toast({ tone: "info", text: tx("editor.captions.retranslateNeeded", { n: lost }) });
  };
  // captions made before the setting existed follow the speech
  // unset: captions made before the choice existed, or added without it (a storyboard's): neither is shown as picked
  const hold = project.settings.captionHold;
  const pickHold = async (mode: "read" | "speech") => {
    const before = caps;
    const v0 = project.version;
    if (!(await edit([{ type: "setCaptionHold", mode }], tx(mode === "read" ? "editor.captions.holdReadUndo" : "editor.captions.holdSpeechUndo")))) return;
    const next = await projectAfter(v0);
    toast({ tone: "info", text: holdSummary(before, next.tracks.filter((t) => t.kind === "caption").flatMap((t) => t.clips), mode) });
  };
  const hasWords = project.assets.some((a) => a.words?.length);
  const handEdited = caps.some((c) => c.label === "手改");
  const lines = project.settings.captionLines;
  const langs = useMemo(() => [...new Set(caps.flatMap((c) => Object.keys(c.translations ?? {})))], [caps]);
  const translationLang = lines.find((l) => l !== "src") ?? langs[0];
  const running = Object.values(jobs).filter((j) => j.status === "running" && j.kind === "translate");
  const kwJob = Object.values(jobs).filter((j) => j.kind === "keywords" && j.status === "running").at(-1);
  const kwCount = caps.filter((c) => c.keywords?.length).length;
  const recommendJob = Object.values(jobs).filter((j) => j.kind === "recommend").at(-1);
  const advice = recommendJob?.status === "done" ? (recommendJob.result as CaptionAdvice) : null;

  /** Emphasis is on by default: a template switch on captions without any marks them again (unless turned off). */
  const applyTemplate = async (x: CaptionTemplate, extra: OpInput[] = [], label = tx("editor.captions.templateUndo", { name: tplText(x).name })) => {
    const ok = await edit([{ type: "setCaptionTemplate", id: x.id }, ...extra], label);
    if (ok && kwCount === 0 && caps.length && emphasisMode !== "off") {
      try { await api.setEmphasis(project.id, "auto"); } catch (e) { toast({ tone: "error", text: errText(e) }); }
    }
  };
  const setEmphasis = async (mode: "auto" | "off", ai = false) => {
    try {
      const r = await api.setEmphasis(project.id, mode, ai);
      toast({ tone: mode === "off" ? "info" : "ok", text: mode === "off" ? tx("editor.captions.emphClearedToast") : ai ? tx("editor.captions.emphAiToast", { n: r.lines }) : tx("editor.captions.emphRedoneToast", { n: r.lines }) });
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const setLineKeywords = (clipId: string, keywords: string[], label: string) => void edit([{ type: "setCaptionKeywords", items: [{ clipId, keywords }] }], label);
  const recommend = async () => {
    try { await api.recommendCaptions(project.id); } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const focusCaption = useEditor((s) => s.focusCaption);
  const listRef = useRef<HTMLOListElement>(null);

  /** Put the cursor in a line once it is on screen (after a split or join the list re-renders). */
  const focusLine = (clipId: string, at: number) => {
    let tries = 0;
    const go = () => {
      const el = listRef.current?.querySelector<HTMLInputElement>(`[data-clip="${clipId}"] .cap-text`);
      if (el) { el.focus(); el.setSelectionRange(at, at); } else if (tries++ < 20) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
  };

  /** 剪映-style line editing: Enter splits at the cursor, Backspace at the start joins the line above, Delete at the end the line below. */
  const lineKeys = (c: Clip) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const caret = el.selectionStart ?? 0;
    const collapsed = caret === (el.selectionEnd ?? caret);
    const where = captionNeighbours(project, c.id);
    // the line is rebuilt by the edit: its own blur must not write the old text back
    const structural = (ops: OpInput[], label: string, then: () => void) => {
      e.preventDefault();
      el.dataset.skipBlur = "1";
      void edit(ops, label).then(then);
    };
    if (e.key === "Enter") {
      const id = `clp_${Math.random().toString(36).slice(2, 10)}`;
      const ops = where && collapsed ? splitCaptionOps(c, where.trackId, el.value, caret, id) : null;
      if (ops) structural(ops, tx("editor.captions.splitUndo"), () => focusLine(id, 0));
      else { e.preventDefault(); el.blur(); }
    } else if (e.key === "Backspace" && collapsed && caret === 0 && where?.prev) {
      const prev = where.prev;
      const prevText = prev.text ?? "";
      structural(mergeCaptionOps(prev, c, prevText, el.value), tx("editor.captions.mergeUndo"), () => focusLine(prev.id, joinText(prevText, el.value).length - el.value.length));
    } else if (e.key === "Delete" && collapsed && caret === el.value.length && where?.next) {
      structural(mergeCaptionOps(c, where.next, el.value, where.next.text ?? ""), tx("editor.captions.mergeUndo"), () => focusLine(c.id, el.value.length));
    }
  };

  // a caption clicked in the preview: bring its row into view and put the cursor in it
  useEffect(() => {
    if (!focusCaption) return;
    const row = listRef.current?.querySelector<HTMLLIElement>(`[data-clip="${CSS.escape(focusCaption.id)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.classList.remove("reveal");
    void row.offsetWidth;
    row.classList.add("reveal");
    row.querySelector<HTMLInputElement>("input.cap-text")?.focus({ preventScroll: true });
  }, [focusCaption]);

  const setStyle = (style: TextStylePatch, label = tx("editor.captions.styleUndo")) => void edit([{ type: "setCaptionStyle", style }], label);
  const setLines = (next: string[], label: string) => void edit([{ type: "updateSettings", patch: { captionLines: next } }], label);
  const options = lineOptions(project.settings.sourceLang, langs);
  const lineLabel = (l: string) => options.find((o) => o.value === l)?.label ?? uiLangName(l);
  const two = twoLines(lines, options);
  const scale = secondLineScale(project.settings);
  const scales = [...new Set([...SECOND_SCALES, scale])].sort((a, b) => a - b);
  // a font for each writing system the captions use: a Chinese line and an English one each have their own
  const scripts = projectScripts(project.settings.sourceLang, langs);
  // until the user switches, fonts are picked for the top line's writing system
  const topScript = scriptOf(lines[0] && lines[0] !== "src" ? lines[0] : project.settings.sourceLang);
  const script = fontScript && scripts.includes(fontScript) ? fontScript : scripts.includes(topScript) ? topScript : scripts[0]!;
  const fontOf = (x: Script) => (x === "han" ? st.font : st.fonts?.[x]);
  const pickFont = (x: Script, family: string, name: string) => {
    if (x === "han") { setStyle({ font: family }, tx("editor.captions.fontUndo", { name })); return; }
    const { [x]: _, ...rest } = st.fonts ?? {};
    setStyle({ fonts: followsTemplateFont(family) ? rest : { ...rest, [x]: family } }, tx("editor.captions.fontUndoScript", { script: uiScriptName(x), name }));
  };
  const fontSummary = scripts.length > 1
    ? scripts.map((x) => tx("editor.captions.fontOfScript", { script: uiScriptName(x), font: followsTemplateFont(fontOf(x)) ? tx("editor.captions.templateFont") : fontName(fontOf(x)!) })).join(" · ")
    : followsTemplateFont(fontOf(script)) ? tx("editor.captions.templateFont") : fontName(fontOf(script)!);
  const translate = async (lang: string) => {
    try {
      await api.translateCaptions(project.id, lang);
      // one line so far: the new language goes under it; with two, which ones show stays the user's choice
      if (lines.length < 2 && !lines.includes(lang)) setLines([lines[0] ?? "src", lang], tx("editor.captions.showLangUndo", { name: uiLangName(lang) }));
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  return (
    <div className="captions">
      <Section title={tx("editor.captions.sectionTemplate")} summary={`${shown.name} · ${shown.hint}`} open={open.template!} onToggle={() => toggle("template")}>
        <div className="tpl-ai">
          <button className="btn sm ai" disabled={!caps.length || recommendJob?.status === "running"} onClick={() => void recommend()}>
            {recommendJob?.status === "running" ? <><i className="spin" />{recommendJob.message ?? tx("editor.captions.aiAnalyzing")}…</> : <><I.sparkle size={13} />{tx("editor.captions.aiRecommend")}</>}
          </button>
          <span className="muted small">{caps.length ? tx("editor.captions.aiRecommendHint") : tx("editor.captions.generateFirst")}</span>
        </div>
        {recommendJob?.status === "error" && <p className="advice-err">{recommendJob.message}</p>}
        {advice && (
          <div className="advice-card">
            {advice.picks.map((pk, i) => {
              const x = templateById(pk.id);
              return (
                <div key={pk.id} className={`advice-row ${x.id === tpl.id ? "on" : ""}`}>
                  <FitStage><CaptionView clip={SAMPLE} tpl={x} style={TextStyle.parse(x.style)} lines={["src"]} sourceLang={SAMPLE_LANG} t={1_300_000} px={15} /></FitStage>
                  <div className="advice-text"><b>{i === 0 ? tx("editor.captions.topPick") : ""}{tplText(x).name}</b><span data-user-content>{pk.reason}</span></div>
                  <button className="btn sm" disabled={x.id === tpl.id && Math.abs(st.y - advice.position) < 0.005}
                    onClick={() => void applyTemplate(x, [{ type: "setCaptionStyle", style: { y: advice.position } }], tx("editor.captions.aiPickUndo", { name: tplText(x).name }))}>
                    {x.id === tpl.id ? tx("editor.captions.inUse") : tx("editor.captions.useThis")}
                  </button>
                </div>
              );
            })}
            <p className="advice-pos"><I.target size={12} />{tx("editor.captions.advicePos", { pct: Math.round(advice.position * 100), reason: advice.positionReason, burned: Boolean(advice.burnedInSubtitles) })}</p>
          </div>
        )}
        {open.template && <TemplateGallery current={tpl.id} onPick={(x) => void applyTemplate(x)} />}
      </Section>

      <Section title={tx("editor.captions.sectionEmphasis")} summary={emphasisMode === "off" ? tx("editor.captions.emphOffShort") : caps.length ? tx("editor.captions.emphSummary", { k: kwCount, n: caps.length, look: emphasisLook(tpl) }) : tx("editor.captions.emphAutoLater")} open={open.emphasis!} onToggle={() => toggle("emphasis")}>
        <div className={`emph-card ${emphasisMode === "off" ? "off" : ""}`}>
          <div className="emph-sample">{emphasisMode === "off" ? <span className="muted small">{tx("editor.captions.emphOffCard")}</span> : <EmphasisSample tpl={tpl} />}</div>
          <p className="small">
            {emphasisMode === "off"
              ? tx("editor.captions.emphOffText")
              : boldParts(tx("editor.captions.emphOnText", { tpl: shown.name, look: emphasisLook(tpl) }))}
          </p>
          <div className="row">
            {emphasisMode === "off" || kwCount === 0
              ? <button className="btn sm" disabled={!caps.length} onClick={() => void setEmphasis("auto")} title={tx("editor.captions.emphRedoTip")}><I.sparkle size={13} />{tx("editor.captions.emphRedo")}</button>
              : <button className="btn sm ghost" onClick={() => void setEmphasis("off")} title={tx("editor.captions.emphClearTip")}><I.close size={13} />{tx("editor.captions.emphClear")}</button>}
            <button className="btn sm ai" disabled={!caps.length || Boolean(kwJob)} onClick={() => void setEmphasis("auto", true)} title={tx("editor.captions.emphAiTip")}>
              {kwJob ? <><i className="spin" />{kwJob.message ?? tx("editor.captions.emphAiBusy")}</> : <><I.sparkle size={13} />{tx("editor.captions.emphAi")}</>}
            </button>
          </div>
        </div>
      </Section>

      <Section title={tx("editor.captions.sectionTune")} summary={tx("editor.captions.tuneSummary", { font: fontSummary, size: st.size, pos: Math.round(st.y * 100) })} open={open.tune!} onToggle={() => toggle("tune")}>
        {scripts.length > 1 && (
          <div className="cap-script">
            <span>{tx("editor.captions.fontFor")}</span>
            <div className="seg sm" role="radiogroup" aria-label={tx("editor.captions.fontForAria")}>
              {scripts.map((x) => <button key={x} role="radio" aria-checked={x === script} className={x === script ? "on" : ""} onClick={() => setFontScript(x)}>{uiScriptName(x)}</button>)}
            </div>
          </div>
        )}
        <FontPicker key={script} script={script} langs={[project.settings.sourceLang, ...langs].filter((l) => scriptOf(l) === script)} value={fontOf(script)} template={tpl} onPick={(family, name) => pickFont(script, family, name)} />
        <div className="cap-controls">
          <label className="slider"><span>{tx("editor.captions.size")} <b>{st.size}</b></span>
            <input type="range" min={32} max={120} value={st.size} onChange={(e) => useEditor.setState({ project: { ...project, settings: { ...project.settings, captionStyle: { ...st, size: Number(e.target.value) } } } })} onPointerUp={(e) => setStyle({ size: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label className="slider"><span>{tx("editor.captions.position")} <b>{Math.round(st.y * 100)}%</b></span>
            <input type="range" min={0.1} max={0.95} step={0.01} value={st.y} onChange={(e) => useEditor.setState({ project: { ...project, settings: { ...project.settings, captionStyle: { ...st, y: Number(e.target.value) } } } })} onPointerUp={(e) => setStyle({ y: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label className="color-field"><span>{tx("editor.captions.colorText")}</span><input type="color" value={st.color} onChange={(e) => setStyle({ color: e.target.value.toUpperCase() })} /></label>
          <label className="color-field"><span>{tx("editor.captions.colorStroke")}</span><input type="color" value={st.strokeColor} onChange={(e) => setStyle({ strokeColor: e.target.value.toUpperCase() })} /></label>
        </div>
      </Section>

      <Section title={tx("editor.captions.sectionLang")} summary={lines.map(lineLabel).join(" + ")} open={open.lang!} onToggle={() => toggle("lang")}>
        <div className="cap-lines">
          <span>{tx("editor.captions.show")}</span>
          <div className="seg sm" role="radiogroup" aria-label={tx("editor.captions.linesAria")}>
            <button role="radio" aria-checked={lines.length < 2} className={lines.length < 2 ? "on" : ""} onClick={() => { if (lines.length > 1) setLines([lines[0]!], tx("editor.captions.oneLineUndo")); }}>{tx("editor.captions.oneLine")}</button>
            <button role="radio" aria-checked={lines.length > 1} className={lines.length > 1 ? "on" : ""} disabled={lines.length < 2 && !two} title={lines.length < 2 && !two ? tx("editor.captions.addLangFirst") : undefined}
              onClick={() => { if (lines.length < 2 && two) setLines(two, tx("editor.captions.twoLinesUndo")); }}>{tx("editor.captions.twoLines")}</button>
          </div>
          <label htmlFor="cap-line-top">{tx("editor.captions.topLine")}</label>
          <select id="cap-line-top" className="field" value={lines[0] ?? "src"} onChange={(e) => setLines(setTop(lines, e.target.value), tx("editor.captions.topLineUndo", { label: lineLabel(e.target.value) }))}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {lines.length > 1 && (
            <>
              <label htmlFor="cap-line-bottom">{tx("editor.captions.bottomLine")}</label>
              <span className="cap-line-bottom">
                <select id="cap-line-bottom" className="field" value={lines[1]} onChange={(e) => setLines(setBottom(lines, e.target.value), tx("editor.captions.bottomLineUndo", { label: lineLabel(e.target.value) }))}>
                  {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <select className="field cap-line-scale" aria-label={tx("editor.captions.secondScaleAria")} value={String(scale)}
                  onChange={(e) => void edit([{ type: "updateSettings", patch: { captionSecondScale: Number(e.target.value) } }], tx("editor.captions.secondScaleUndo", { pct: Math.round(Number(e.target.value) * 100) }))}>
                  {scales.map((v) => <option key={v} value={String(v)}>{tx("editor.captions.secondScaleOption", { pct: Math.round(v * 100) })}</option>)}
                </select>
              </span>
            </>
          )}
        </div>
        <ul className="lang-list">
          {langs.map((l) => {
            const n = caps.filter((c) => c.translations?.[l]).length;
            return (
              <li key={l}>
                <span className="lang-name">{isRtl(l) ? tx("editor.captions.langRtl", { name: uiLangName(l) }) : uiLangName(l)}</span>
                <span className="muted small">{n}/{caps.length}</span>
                {n < caps.length && <button className="btn sm ghost" onClick={() => void translate(l)}>{tx("editor.captions.completeTranslation")}</button>}
                <button className="icon-btn ghost" aria-label={tx("editor.captions.removeLangAria", { name: uiLangName(l) })} onClick={() => void edit([{ type: "removeCaptionLanguage", lang: l }], tx("editor.captions.removeLangUndo", { name: uiLangName(l) }))}><I.close size={13} /></button>
              </li>
            );
          })}
        </ul>
        <label className="add-lang">
          <I.plus size={14} />
          <select value="" disabled={!caps.length} onChange={(e) => { if (e.target.value) void translate(e.target.value); }} aria-label={tx("editor.captions.addLangAria")}>
            <option value="">{caps.length ? tx("editor.captions.aiTranslateTo") : tx("editor.captions.generateFirst")}</option>
            {LANGUAGES.filter((l) => !langs.includes(l.code)).map((l) => <option key={l.code} value={l.code}>{isRtl(l.code) ? tx("editor.captions.langOptionRtl", { name: uiLangName(l.code) }) : uiLangName(l.code)}</option>)}
          </select>
        </label>
        {running.map((j) => <div key={j.id} className="job-line"><i className="spin" />{j.label} {Math.round(j.progress * 100)}%</div>)}
      </Section>

      <section className="cap-section">
        <div className="set-head">
          <h3>{tx("editor.captions.listTitle")} <span className="muted small">{tx("editor.captions.count", { n: caps.length })}</span></h3>
          {hasWords && (
            <span className="row">
              <label className="mini-field">{tx("editor.captions.perLine")} <input type="number" min={6} max={30} value={maxChars} onChange={(e) => setMaxChars(Number(e.target.value))} /> {tx("editor.captions.charUnit")}</label>
              <button className="btn sm" title={tx("editor.captions.regenerateTip")} onClick={() => void regenerate()}>{caps.length ? tx("editor.captions.regenerate") : tx("editor.captions.generate")}</button>
            </span>
          )}
        </div>
        {caps.length > 0 && (
          <div className="cap-hold">
            <span>{tx("editor.captions.hold")}</span>
            <div className="seg sm" role="radiogroup" aria-label={tx("editor.captions.holdAria")}>
              {([["read", tx("editor.captions.holdRead"), tx("editor.captions.holdReadTip")], ["speech", tx("editor.captions.holdSpeech"), tx("editor.captions.holdSpeechTip")]] as const).map(([mode, label, hint]) => (
                <button key={mode} role="radio" aria-checked={hold === mode} className={hold === mode ? "on" : ""} title={hint}
                  onClick={() => void pickHold(mode)}>{label}</button>
              ))}
            </div>
            {hold && <span className="muted small">{tx(hold === "read" ? "editor.captions.holdReadNote" : "editor.captions.holdSpeechNote")}</span>}
          </div>
        )}
        {handEdited && <p className="muted small">{tx("editor.captions.handEdited")}</p>}
        <ol className="cap-list" ref={listRef}>
          {caps.map((c) => {
            const now = playhead >= c.start && playhead < c.start + c.duration;
            const tr = translationLang ? c.translations?.[translationLang] : undefined;
            return (
              <li key={c.id} data-clip={c.id} className={now ? "now" : ""}>
                <button className="cap-time" onClick={() => { seek(c.start + Math.min(450_000, c.duration / 2)); select([c.id]); }}>{tc(c.start)}</button>
                <div className="cap-texts">
                  <input className="cap-text" defaultValue={c.text} key={`${c.id}-${c.text}`} aria-label={tx("editor.captions.lineAria", { time: tc(c.start) })}
                    title={tx("editor.captions.lineTip")}
                    onSelect={(e) => {
                      const el = e.currentTarget;
                      const part = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0).trim();
                      setSelected(part && part.length <= 8 && el.value === c.text ? { id: c.id, text: part } : selected?.id === c.id ? null : selected);
                    }}
                    onBlur={(e) => { if (e.target.dataset.skipBlur) return; const v = e.target.value.trim(); if (v && v !== c.text) void edit([{ type: "updateClip", clipId: c.id, patch: { text: v, label: "手改" } }], tx("editor.captions.lineEditUndo")); }}
                    onKeyDown={lineKeys(c)} />
                  {translationLang && (
                    <input className="cap-text tr" dir={isRtl(translationLang, tr) ? "rtl" : "ltr"} defaultValue={tr ?? ""} key={`${c.id}-${translationLang}-${tr}`} placeholder={tx("editor.captions.translation", { name: uiLangName(translationLang) })} aria-label={tx("editor.captions.translationAria", { name: uiLangName(translationLang), time: tc(c.start) })}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v !== (tr ?? "")) void edit([{ type: "setCaptionTranslations", lang: translationLang, items: [{ clipId: c.id, text: v }] }], tx("editor.captions.translationUndo")); }}
                      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                  )}
                  <LineKeywords clip={c} pending={selected?.id === c.id ? selected.text : null} onChange={(kws, label) => { setSelected(null); setLineKeywords(c.id, kws, label); }} />
                </div>
              </li>
            );
          })}
        </ol>
        {!caps.length && !hasWords && <p className="muted small"><I.caption size={13} /> {tx("editor.captions.noWordsHint")}</p>}
      </section>
    </div>
  );
}
