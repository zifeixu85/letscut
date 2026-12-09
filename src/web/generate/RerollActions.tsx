import { useEffect, useMemo, useState, type ReactNode } from "react";
import { describeParams, fitParams, type ModelInfo } from "../../core/generate/models.ts";
import { optionRows } from "../../core/generate/options.ts";
import { checkSpend, MUSIC_PROMPT_MAX, round2, type GenKind, type GenParams } from "../../core/generate/plan.ts";
import { recommend, type Need, type Offer } from "../../core/generate/recommend.ts";
import { t, type Key } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, RerollRefused, type GroupRecipe, type GroupState, type Limits, type RerollChange } from "./api.ts";
import { useModels, useRecords, type PanelMode } from "./hooks.ts";
import { canPay, WINDOW_HINT } from "./window.ts";
import { ModelSelect, OptionRows } from "./OptionsForm.tsx";
import { fmt } from "./parts.tsx";

/**
 * Rerolls of a version group (docs/research/2026-10-29-ai-generation.md §5.3, figures ④ ⑤): the same recipe again,
 * another model, another prompt and — for a draft video — the final tier from this version's first frame. Every button
 * carries its price and the click is the approval; a price that moved comes back on the button for another click.
 * The first new version goes into the clip the reroll was asked from, unless that clip is changed meanwhile.
 */

export interface RerollActionsProps {
  projectId: string;
  st: GroupState;
  /** the clip asked from: the first new version goes there */
  clipId?: string;
  /** the panel open now (the clip menu can open one) */
  panel: PanelMode | null;
  setPanel: (p: PanelMode | null) => void;
  /** put words in the chat box (「说说哪里不好，让 AI 改写」); without a chat the button is not shown */
  onDraft?: (text: string) => void;
  onDone: (st: GroupState) => void;
}

/** common fixes a click adds to the prompt (figure ⑤): what the button says, and what it adds (in the interface's language; music prompts are English) */
type FixWords = Exclude<Extract<Key, `generate.fix.${string}`>, "generate.fix.join">;
const FIXES: Record<GenKind, Array<[label: FixWords, text: FixWords | string]>> = {
  video: [["generate.fix.slower", "generate.fix.slowerText"], ["generate.fix.noPeople", "generate.fix.noPeopleText"], ["generate.fix.brighter", "generate.fix.brighterText"], ["generate.fix.real", "generate.fix.realText"], ["generate.fix.daytime", "generate.fix.daytimeText"]],
  image: [["generate.fix.brighter", "generate.fix.brighterText"], ["generate.fix.real", "generate.fix.realText"], ["generate.fix.daytime", "generate.fix.daytimeText"], ["generate.fix.space", "generate.fix.spaceText"]],
  music: [["generate.fix.softer", "softer, fewer instruments"], ["generate.fix.faster", "faster tempo"], ["generate.fix.noDrums", "no drums"], ["generate.fix.warmer", "warmer, gentle"]],
};
const words = (k: FixWords | string): string => (k.startsWith("generate.") ? t(k as FixWords) : k);
const addFix = (prompt: string, kind: GenKind, fix: string) => {
  const p = prompt.trim();
  if (kind === "music") return p ? `${p}, ${fix}` : fix;
  return t("generate.fix.join", { prompt: p, fix });
};

/** `text` with `part` in bold (a name inside a sentence of the table); plain when the sentence does not hold it as given */
function Emph({ text, part }: { text: string; part: string }) {
  const at = part ? text.indexOf(part) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<b>{part}</b>{text.slice(at + part.length)}</>;
}

/** A button with its price: the click spends it (one that only `opens` a panel spends nothing yet; `from`: the cheapest of several). */
function Priced({ label, icon, credits, from, opens, busy, limits, hint, primary, onClick }: { label: string; icon: ReactNode; credits: number | null | undefined; from?: boolean; opens?: boolean; busy: boolean; limits: Limits; hint: string; primary?: boolean; onClick: () => void }) {
  const known = credits !== null && credits !== undefined;
  const check = known && !opens ? checkSpend(credits, limits) : null;
  const over = check !== null && !check.ok;
  // the click spends: only from the app window
  const away = !opens && !canPay(limits);
  return (
    <button type="button" className={`gen-act ${primary ? "final" : ""}`} disabled={busy || (!opens && !known) || over || away} title={away ? WINDOW_HINT : over ? check.message : hint} onClick={onClick}>
      {icon}<span className="l">{label}</span>
      <b>{busy ? <i className="spin" /> : over ? t("generate.limit.over") : known ? (from ? t("generate.price.from", { price: fmt(credits) }) : fmt(credits)) : "—"}</b>
    </button>
  );
}

const needOf = (kind: GenKind, r: GroupRecipe, stage = r.stage ?? "draft"): Need => ({
  kind, stage, params: r.params, stills: Boolean(r.first || r.last || r.references?.length), frames: Boolean(r.first || r.last),
  ...(r.text ? { text: true } : {}), ...(r.use ? { use: r.use } : {}),
});

export function RerollActions({ projectId, st, clipId, panel, setPanel, onDraft, onDone }: RerollActionsProps) {
  const group = st.group!;
  const limits = st.limits!;
  const from = st.from;
  const version = group.versions.find((v) => v.takeId === from) ?? group.versions.at(-1)!;
  const recipe = group.recipes[version.itemId]!;
  const models = useModels();
  const records = useRecords(panel === "model");
  const canvas = useEditor((s) => s.project?.settings) ?? { width: 1920, height: 1080 };
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // the price of one version that moved, by button, until the next click
  const [moved, setMoved] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<{ model: string; name: string; params: GenParams; credits?: number | null; before?: ModelInfo } | null>(null);
  const list = models?.[group.kind].models ?? [];
  const need = useMemo(() => needOf(group.kind, recipe), [group.kind, recipe]);
  const cheapest = useMemo(() => {
    if (!list.length) return null;
    const a = recommend(need, list, { canvas, purpose: models?.[group.kind].default ?? null });
    const prices = [a.pick, ...a.draft, ...a.final, ...a.other].filter((o): o is Offer => Boolean(o) && !o!.avoid && o!.model !== recipe.model && o!.credits !== null).map((o) => o.credits!);
    return prices.length ? Math.min(...prices) : null;
  }, [need, list, canvas, models, group.kind, recipe.model]);

  const go = async (key: string, change: RerollChange, credits: number) => {
    setBusy(key);
    setErr(null);
    try {
      const r = await genApi.reroll(projectId, group.group, { ...change, ...(clipId ? { clipId } : {}) }, credits);
      onDone({ ...st, group: r.group, limits: r.limits });
      setMoved({});
      setPicked(null);
      setPanel(null);
    } catch (e) {
      if (e instanceof RerollRefused && e.credits !== null && e.code === "price_changed") setMoved((m) => ({ ...m, [key]: round2(e.credits! / change.takes) }));
      setErr(errText(e));
    } finally {
      setBusy(null);
    }
  };

  // a model chosen in the picker: the platform's price for it before the click that approves
  useEffect(() => {
    if (!picked || picked.credits !== undefined) return;
    let gone = false;
    genApi.rerollPrice(projectId, group.group, { from, mode: "model", model: picked.model, params: picked.params, takes: 1 })
      .then((q) => { if (!gone) setPicked((p) => (p ? { ...p, credits: q.credits ?? null, params: q.params ?? p.params } : p)); }, (e: unknown) => { if (!gone) { setErr(errText(e)); setPicked((p) => (p ? { ...p, credits: null } : p)); } });
    return () => { gone = true; };
  }, [picked, projectId, group.group, from]);

  const again = moved.again ?? st.quotes?.again.credits;
  const final = st.quotes?.final;
  const finalCredits = moved.final ?? final?.credits;
  const nameOf = (key: string) => list.find((m) => m.key === key)?.name ?? key;
  return (
    <div className="gen-rerolls">
      {!canPay(limits) && <p className="gen-window"><I.lock size={12} />{t("generate.reroll.needsWindow", { hint: WINDOW_HINT })}</p>}
      <Priced label={t("generate.reroll.againSame")} icon={<I.redo size={13} />} credits={again} busy={busy === "again"} limits={limits} hint={t("generate.reroll.againTip")}
        onClick={() => void go("again", { from, mode: "again", takes: 1 }, again!)} />
      {list.length > 1 && <Priced label={t("generate.reroll.model")} icon={<I.layout size={13} />} credits={cheapest} from opens busy={false} limits={limits} hint={t("generate.reroll.modelTip")} onClick={() => { setPicked(null); setPanel(panel === "model" ? null : "model"); }} />}
      <Priced label={t("generate.reroll.prompt")} icon={<I.text size={13} />} credits={again} opens busy={false} limits={limits} hint={t("generate.reroll.promptTip")} onClick={() => setPanel(panel === "prompt" ? null : "prompt")} />
      {final && final.credits !== undefined && final.model && (
        <Priced label={t("generate.reroll.final", { model: nameOf(final.model), res: final.params?.resolution ?? "" })} icon={<I.bolt size={13} />} credits={finalCredits} busy={busy === "final"} limits={limits} primary
          hint={t("generate.reroll.finalTip")} onClick={() => void go("final", { from, mode: "final", frame: true, takes: 1 }, finalCredits!)} />
      )}
      {panel === "model" && models && (() => {
        // the same dropdown and standard options as the dock: the options follow the chosen model
        const model = picked?.model ?? recipe.model;
        const params = picked?.params ?? recipe.params;
        const info = list.find((m) => m.key === model);
        const choose = (m: ModelInfo) => setPicked({ model: m.key, name: m.name, params: fitParams(m, group.kind, params, canvas, recipe.stage).params, before: info });
        return (
          <div className="gen-params gen-reroll-opts">
            <span>{t("generate.field.model")}</span>
            <ModelSelect kind={group.kind} models={list} purpose={models[group.kind].default} current={model} params={params} need={need} canvas={canvas} records={records} onPick={choose}
              priceFor={{ first: Boolean(recipe.first), last: Boolean(recipe.last), references: recipe.references?.length ?? 0, promptChars: recipe.prompt.length, ...(recipe.music ? { music: recipe.music } : {}) }} />
            {group.kind !== "music" && <OptionRows rows={optionRows(group.kind, info, params, picked?.before)} onPick={(key, value) => setPicked({ model, name: nameOf(model), params: { ...params, [key]: value }, before: picked?.before })} />}
          </div>
        );
      })()}
      {picked && panel !== "prompt" && (
        <div className="gen-confirm">
          <span><Emph text={t("generate.reroll.withModel", { model: picked.name, params: describeParams(group.kind, picked.params) })} part={picked.name} /></span>
          <Priced label={t("generate.reroll.go")} icon={<I.redo size={13} />} credits={moved.model ?? picked.credits} busy={busy === "model" || picked.credits === undefined} limits={limits} hint={t("generate.reroll.submitTip")}
            onClick={() => void go("model", { from, mode: "model", model: picked.model, params: picked.params, takes: 1 }, (moved.model ?? picked.credits)!)} />
          <button type="button" className="btn sm ghost" onClick={() => setPicked(null)}>{t("common.cancel")}</button>
        </div>
      )}
      {panel === "prompt" && (
        <RerollPrompt kind={group.kind} label={group.label} recipe={recipe} modelName={nameOf(recipe.model)} each={moved.prompt ?? again ?? null} limits={limits} busy={busy === "prompt"} onDraft={onDraft} n={version.n}
          onGo={(prompt, takes, credits) => void go("prompt", { from, mode: "prompt", prompt, takes }, credits)} onClose={() => setPanel(null)} />
      )}
      {err && <p className="gen-err">{err}</p>}
    </div>
  );
}

/** 改提示词重抽 (figure ⑤): the prompt, fixes a click adds, the AI to rewrite it, how many versions; the button is the price. */
function RerollPrompt({ kind, label, recipe, modelName, each, limits, busy, onDraft, n, onGo, onClose }: {
  kind: GenKind; label: string; recipe: GroupRecipe; modelName: string; each: number | null; limits: Limits; busy: boolean; n: number;
  onDraft?: (text: string) => void; onGo: (prompt: string, takes: number, credits: number) => void; onClose: () => void;
}) {
  const [text, setText] = useState(recipe.prompt);
  const [takes, setTakes] = useState(1);
  const credits = each === null ? null : round2(each * takes);
  const left = round2(Math.max(0, limits.perDay - limits.spentToday));
  const max = kind === "music" ? MUSIC_PROMPT_MAX : 2000;
  return (
    <div className="gen-reprompt" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <header><b>{t("generate.reroll.promptTitle", { label })}</b><span>{t("generate.reroll.promptNote")}</span></header>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={max} aria-label={t("generate.reroll.newPrompt")} autoFocus />
      <div className="gen-fixes">
        {FIXES[kind].map(([l, fix]) => <button key={l} type="button" className="gen-fix" onClick={() => setText((now) => addFix(now, kind, words(fix)))}>{t(l)}</button>)}
        {onDraft && <button type="button" className="gen-fix ai" onClick={() => { onDraft(t("generate.reroll.askAi", { label, n })); onClose(); }} title={t("generate.reroll.askAiTip")}><I.sparkle size={11} />{t("generate.reroll.askAiLabel")}</button>}
      </div>
      <div className="gen-chips">
        <span className="gen-chip model">{kind === "video" && <span className="tier">{recipe.stage === "final" ? t("generate.tier.finalShort") : t("generate.tier.draftShort")}</span>}{modelName}{recipe.params.resolution ? ` · ${recipe.params.resolution}` : ""}</span>
        <span className="gen-chip">{describeParams(kind, recipe.params, recipe.music)}</span>
        <span className="gen-takes" title={t("generate.reroll.takesTip")}>
          <button type="button" aria-label={t("generate.reroll.fewer")} disabled={takes <= 1} onClick={() => setTakes(takes - 1)}>−</button>
          <b>{t("generate.count.versions", { n: takes })}</b>
          <button type="button" aria-label={t("generate.reroll.more")} disabled={takes >= 4} onClick={() => setTakes(takes + 1)}>+</button>
        </span>
      </div>
      <footer>
        <Priced label={t("generate.reroll.goN", { n: takes })} icon={<I.redo size={13} />} credits={credits} busy={busy} limits={limits} hint={t("generate.reroll.submitTip")} primary
          onClick={() => { if (credits !== null && text.trim().length >= 2) onGo(text.trim(), takes, credits); }} />
        <button type="button" className="btn sm ghost" onClick={onClose}>{t("common.cancel")}</button>
        <span className="gen-left">{t("generate.limit.left", { left: fmt(left) })}</span>
      </footer>
    </div>
  );
}
