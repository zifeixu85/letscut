import { useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu, type MenuEntry } from "../components/ContextMenu.tsx";
import { secondsText } from "../../core/generate/extend.ts";
import { describeParams, fitParams, type ModelInfo } from "../../core/generate/models.ts";
import { optionRows } from "../../core/generate/options.ts";
import { isGeneration, lyricsOf, MUSIC_PROMPT_MAX, retryable, round2, type GenKind, type GenParams, type GenTake } from "../../core/generate/plan.ts";
import { tierOf } from "../../core/generate/recommend.ts";
import { fmt as f, t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { genApi, type Allowance, type Limits, type PlanItemView, type PlanView } from "./api.ts";
import { MusicPlay } from "../music/MusicTakeRow.tsx";
import { LyricsField, LyricsPeek } from "./Lyrics.tsx";
import { toChat } from "./chat.ts";
import { showInMedia, showOnTimeline } from "./locate.ts";
import { ModelSelect, OptionRows } from "./OptionsForm.tsx";
import { DockMenu } from "./DockMenu.tsx";
import { Budget, budgetText, Chev, fmt, hhmm, KIND_NAME, Label, mmss, Stills, Thumb } from "./parts.tsx";
import { putPlan, refreshPlans, usePlans } from "./store.ts";
import { ACTIVE } from "./tasks.ts";
import { needOf, usePlanEdits, type PlanEdits } from "./usePlanEdits.ts";
import { canPay, WINDOW_HINT } from "./window.ts";
import { lineNo, lineWhere, VoiceLine, VoiceSummary } from "./VoiceLines.tsx";
import { allVoice, inYuan, linePrice, moneyOf, yuanText } from "./voice-money.ts";
import { cost } from "../keys/cost.ts";
import { Cost } from "../keys/Cost.tsx";
import { taskWords } from "../ui/tasks.ts";

/**
 * One task in the dock (docs/research/2026-10-30-generation-dock.md §2.3–2.5). Waiting for the user: one line per
 * item and the confirm bar; a line opens that item's prompt, model and options. Approved: one line per version — its
 * progress, putting it on the timeline or taking it back, retrying a failure.
 */

export interface DockTaskProps { projectId: string; plan: PlanView; limits: Limits; allowance: Allowance | null; onBack: () => void; onClose: () => void }

const MUSIC_SECONDS = [30, 60, 90, 120, 180];

/**
 * Take a finished version back off the timeline: a clip it was swapped into goes back as it was, another shows the
 * version before, a first version leaves the timeline — decided by the server on the project as it is now, as one
 * undoable change.
 */
export async function takeBack(projectId: string, takeId: string): Promise<void> {
  const r = await genApi.back(projectId, takeId);
  putPlan(projectId, r.plan);
  await refreshPlans(projectId, true);
}

function Nav({ back, title, chip, menu, onBack, onClose }: { back: string; title?: string; chip?: React.ReactNode; menu?: React.ReactNode; onBack: () => void; onClose: () => void }) {
  return (
    <header className="gen-dock-nav">
      <button type="button" className="gen-back" onClick={onBack} title={t("generate.nav.back")}><Chev dir="left" /><span data-user-content="">{back}</span></button>
      {title && <b title={title} data-user-content="">{title}</b>}
      <span className="gen-sp" />
      {chip}
      {menu}
      <button type="button" className="icon-btn" aria-label={t("generate.dock.hide")} title={t("generate.dock.hide")} onClick={onClose}><Chev dir="down" /></button>
    </header>
  );
}

/** Where the card came from: the conversation, which the line in the chat opens again. */
function From({ plan, text }: { plan: PlanView; text: string }) {
  const chat = document.getElementById(`gen-${plan.id}`);
  return (
    <p className="gen-from">
      {text}{plan.note && <q data-user-content="">{plan.note}</q>}
      {chat && <button type="button" className="gen-link" onClick={() => chat.scrollIntoView({ block: "center", behavior: "smooth" })}>{t("generate.card.seeInChat")}</button>}
    </p>
  );
}

export function DockTask(props: DockTaskProps) {
  return props.plan.items.some((i) => i.status === "pending") ? <PendingTask {...props} /> : <MadeTask {...props} />;
}

function PendingTask({ projectId, plan, limits, allowance, onBack, onClose }: DockTaskProps) {
  const pe = usePlanEdits(projectId, plan, limits);
  const [itemId, setItemId] = useState<string | null>(null);
  const [more, setMore] = useState<{ x: number; y: number } | null>(null);
  const chat = useEditor((s) => s.surface) === "app";
  const item = itemId ? pe.pending.find((i) => i.id === itemId) : undefined;
  if (item) return <ItemView projectId={projectId} plan={plan} item={item} pe={pe} onBack={() => setItemId(null)} onClose={onClose} />;
  const made = plan.items.filter((i) => i.status !== "pending");
  const sends = pe.chosen.filter((i) => i.first || i.last || i.references?.length);
  const versions = pe.chosen.reduce((n, i) => n + pe.now(i).takes, 0);
  // a card of lines to read says 句 / 配 / 不配, and 元 when 我的声音 reads them all
  const lines = allVoice(pe.pending);
  const yuan = inYuan(pe.chosen);
  const free = pe.chosen.filter((i) => i.kind === "voice" && pe.now(i).credits === 0).length;
  const overseas = sends.some((i) => pe.models?.overseas.includes(pe.now(i).model));
  const money = pe.unpriced ? "—" : yuan ? yuanText(pe.total) : cost(pe.total);
  // the voice is said once above the lines when they all share it
  const voices = new Set(pe.pending.map((i) => i.voice?.voiceName ?? ""));
  const oneVoice = lines && voices.size === 1;
  const actions: MenuEntry[] = [
    ...(chat ? [{ label: t("generate.act.change"), hint: t("generate.act.changeTip"), onSelect: () => toChat("draft", t("generate.act.changeDraft", { title: plan.title })) }] : []),
    { label: lines ? t("generate.act.declineVoice") : t("generate.act.decline"), onSelect: () => void pe.decline() },
  ];
  return (
    <>
      <Nav back={t("generate.nav.all")} title={plan.title} menu={<DockMenu projectId={projectId} allowance={allowance} limits={limits} />} onBack={onBack} onClose={onClose} />
      <div className="gen-dock-body">
        <div className="gen-detail">
          <From plan={plan} text={t("generate.card.proposed", { ai: plan.by !== "user", time: hhmm(plan.createdAt) })} />
          {oneVoice && <VoiceSummary items={pe.pending} />}
          {pe.canSwitch && (
            <div className="gen-tiers">
              <div className="seg sm" role="radiogroup" aria-label={t("generate.tier.choose")}>
                {(["draft", "final"] as const).map((tier) => (
                  <button key={tier} type="button" role="radio" aria-checked={pe.cardTier === tier} className={pe.cardTier === tier ? "on" : ""} disabled={pe.busy !== null}
                    title={tier === "draft" ? t("generate.tier.draftTip") : t("generate.tier.finalTip")} onClick={() => { if (pe.cardTier !== tier) pe.switchTier(tier); }}>{tier === "draft" ? t("generate.tier.draft") : t("generate.tier.final")}</button>
                ))}
              </div>
              <span>{pe.cardTier === "final" ? t("generate.tier.finalNote") : pe.cardTier === "draft" ? t("generate.tier.draftNote") : t("generate.tier.mixed")}</span>
            </div>
          )}
          <ul className="gen-lines">
            {pe.pending.map((i) => {
              const x = pe.now(i);
              // a line a paid voice will read: its words, where it goes and its price
              if (!isGeneration(i)) return <VoiceLine key={i.id} n={lineNo(plan.items, i.id)} item={i} x={x} showVoice={!oneVoice} onOpen={() => setItemId(i.id)} />;
              const name = pe.models?.[i.kind].models.find((m) => m.key === x.model)?.name ?? i.modelName ?? x.model;
              return (
                <li key={i.id}>
                  <button type="button" className={`gen-line ${x.skip ? "off" : ""}`} onClick={() => setItemId(i.id)} title={t("generate.item.editTip")}>
                    <Thumb projectId={projectId} kind={i.kind} frame={(i.first ?? i.references?.[0])?.file} />
                    <span className="gen-line-main">
                      <b data-user-content=""><Label item={i} /></b>
                      <span>{i.kind === "video" && <span className="tier">{x.stage === "final" ? t("generate.tier.finalShort") : t("generate.tier.draftShort")}</span>}{name} · {describeParams(i.kind, x.params, x.music)}{(i.first || i.last || i.references?.length) && <span className="send">{t("generate.item.sends")}</span>}</span>
                    </span>
                    <span className="gen-line-side">{x.loading ? <i className="spin" /> : x.credits === null ? "—" : fmt(x.credits * x.takes)}<small>{x.skip ? t("generate.item.skipped") : i.kind === "music" ? t("generate.count.runs", { n: x.takes }) : t("generate.count.versions", { n: x.takes })}</small></span>
                  </button>
                  {i.kind === "music" && lyricsOf(x.music) && <LyricsPeek lyrics={lyricsOf(x.music)} onEdit={() => setItemId(i.id)} />}
                </li>
              );
            })}
          </ul>
          {made.length > 0 && <Versions projectId={projectId} plan={{ ...plan, items: made }} onLeave={onClose} />}
          {sends.length > 0 && <p className="gen-fit"><I.lock size={11} />{t("generate.card.sends", { n: sends.length, overseas: Boolean(overseas) })}</p>}
        </div>
      </div>
      <footer className="gen-bar-foot">
        <div className="gen-sum">
          <span className="gen-total" {...(!yuan && !pe.unpriced ? { title: t("generate.price.aboutYuan", { amount: f.num(pe.total / 10, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) } : {})}>
            {lines ? t("generate.count.lines", { n: pe.chosen.length }) : t("generate.count.items", { n: pe.chosen.length })}{versions !== pe.chosen.length ? ` · ${t("generate.count.versions", { n: versions })}` : ""} · <b>{money}</b>
            {free > 0 && <small>{t("generate.card.freeLinesTail", { n: free })}</small>}
          </span>
          <span className="gen-sum-day">{budgetText(limits, pe.total)}</span>
        </div>
        <Budget limits={limits} total={pe.total} />
        {!pe.limit.ok && pe.chosen.length > 0 && <p className="gen-warn">{pe.limit.message}</p>}
        <div className="gen-actions">
          <button type="button" className={`icon-btn ${more ? "on" : ""}`} aria-label={t("generate.dock.more")} title={t("generate.dock.more")} aria-haspopup="menu" aria-expanded={Boolean(more)} disabled={pe.busy !== null}
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMore(more ? null : { x: r.left, y: r.top - 4 }); }}><I.more size={16} /></button>
          {/* on the page itself: the dock's blur makes it the frame of anything fixed inside it */}
          {more && createPortal(<ContextMenu x={more.x} y={more.y} items={actions} onClose={() => setMore(null)} />, document.body)}
          <span className="gen-sp" />
          {/* outside the app window the server refuses to spend: say where to confirm instead */}
          {!canPay(limits) ? <span className="gen-window"><I.lock size={12} />{WINDOW_HINT}</span> : <>
            {pe.tryOne && <button type="button" className="btn" disabled={!pe.tryOne.ok || pe.busy !== null} onClick={() => void pe.decide("try")} title={lines ? t("generate.act.tryLineTip", { price: moneyOf(pe.chosen.slice(0, 1), pe.firstCost!) }) : t("generate.act.tryOneTip", { label: pe.chosen[0]!.label, price: cost(pe.firstCost!) })}>{pe.busy === "try" && <i className="spin" />}{lines ? t("generate.act.tryLine") : t("generate.act.tryOne")}</button>}
            <button type="button" className="btn primary" disabled={!pe.chosen.length || pe.unpriced || !pe.limit.ok || pe.busy !== null} onClick={() => void pe.decide("approve")}>
              {pe.busy === "approve" ? <i className="spin" /> : <I.check size={13} />}{t("generate.act.approve")} {money}
            </button>
          </>}
        </div>
        {pe.err && <p className="gen-err">{pe.err}</p>}
      </footer>
    </>
  );
}

/** Where an item goes once it is made, in a line. */
function goesTo(item: PlanItemView): string {
  if (item.after) {
    const s = secondsText(item.after.length / 1e6);
    return item.after.shift ? t("generate.goes.afterShift", { of: item.after.of, s }) : t("generate.goes.after", { of: item.after.of, s });
  }
  if (item.kind === "music") return item.place ? t("generate.goes.music", item.place.start ? { at: mmss(item.place.start) } : {}) : t("generate.goes.media");
  if (item.at === undefined) return t("generate.goes.media");
  return t("generate.goes.overlay", { at: mmss(item.at), ...(item.kind === "video" ? { sound: Boolean(item.volume) } : {}) });
}

type ItemViewProps = { projectId: string; plan: PlanView; item: PlanItemView; pe: PlanEdits; onBack: () => void; onClose: () => void };

/** One item opened on the card: a generation's model and options, or a line's words. */
function ItemView(props: ItemViewProps) {
  const { item } = props;
  return isGeneration(item) ? <GenItemView {...props} item={item} /> : <VoiceItemView {...props} />;
}

/** A line to read, opened: its words can change (priced again), and it can be left out. Voice and place stay as asked. */
function VoiceItemView({ projectId, plan, item, pe, onBack, onClose }: ItemViewProps) {
  const x = pe.now(item);
  const v = item.voice;
  const [text, setText] = useState(x.prompt);
  const commit = () => { const t = text.trim(); if (t && t !== x.prompt) void pe.edit(item, { prompt: t }); };
  const back = () => { commit(); onBack(); };
  return (
    <>
      <Nav back={plan.title} onBack={back} onClose={onClose} />
      <div className="gen-dock-body">
        <div className="gen-detail">
          <div className="gen-item-head">
            <Thumb projectId={projectId} kind="voice" />
            <div><b>{t("generate.voice.lineNo", { n: lineNo(plan.items, item.id) })}</b><span>{v ? lineWhere(v) : t("generate.voice.voiceover")}</span></div>
          </div>
          <label className="gen-field">
            <span className="l">{t("generate.voice.text")}<em>{t("generate.chars", { n: [...text].length })}</em></span>
            {/* Esc closes the dock with the box still focused: keep what was typed first */}
            <textarea value={text} rows={4} maxLength={4000} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Escape") commit(); }} />
          </label>
          {v && (
            <div className="gen-params">
              <span>{t("generate.voice.voice")}</span><span className="gen-param-text">{v.voiceName}</span>
              <span>{t("generate.voice.place")}</span><span className="gen-param-text">{v.replaceClipId ? t("generate.voice.redoInPlace") : t("generate.voice.at", { at: mmss(v.start) })}</span>
              {v.tone && <><span>{t("generate.voice.tone")}</span><span className="gen-param-text">{v.tone}</span></>}
              {v.cached && <p className="gen-param-note">{t("generate.voice.cachedNote")}</p>}
            </div>
          )}
          {x.error && <p className="gen-err">{t("generate.price.unknownWhy", { reason: x.error })}</p>}
        </div>
      </div>
      <footer className="gen-item-foot">
        <b>{x.loading ? <i className="spin" /> : linePrice(v, x.credits)}</b>
        <button type="button" className="btn sm ghost" onClick={() => void pe.edit(item, { skip: !x.skip })}>{x.skip ? t("generate.item.restore") : t("generate.voice.leaveOut")}</button>
        <button type="button" className="btn sm primary" onClick={back}>{t("generate.act.ok")}</button>
      </footer>
    </>
  );
}

function GenItemView({ projectId, plan, item, pe, onBack, onClose }: ItemViewProps & { item: PlanItemView & { kind: GenKind } }) {
  const x = pe.now(item);
  const [prompt, setPrompt] = useState(x.prompt);
  const [before, setBefore] = useState<ModelInfo | undefined>();
  const list = pe.models?.[item.kind].models ?? [];
  const info = list.find((m) => m.key === x.model);
  const commit = () => { const p = prompt.trim(); if (p.length >= 2 && p !== x.prompt) void pe.edit(item, { prompt: p }); };
  const back = () => { commit(); onBack(); };
  const pickModel = (m: ModelInfo) => {
    setBefore(info);
    const tier = tierOf(m.key);
    void pe.edit(item, { model: m.key, params: fitParams(m, item.kind, x.params, pe.canvas, x.stage).params, ...(item.kind === "video" && tier !== "both" ? { stage: tier } : {}) });
  };
  const set = (patch: GenParams) => void pe.edit(item, { params: patch });
  const music = item.kind === "music";
  const seconds = [...new Set([...MUSIC_SECONDS, x.music?.duration ?? 60])].sort((a, b) => a - b);
  return (
    <>
      <Nav back={plan.title} onBack={back} onClose={onClose} />
      <div className="gen-dock-body">
        <div className="gen-detail">
          <div className="gen-item-head">
            <Thumb projectId={projectId} kind={item.kind} frame={(item.first ?? item.references?.[0])?.file} />
            <div><b data-user-content=""><Label item={item} /></b><span>{KIND_NAME[item.kind]} · {goesTo(item)}</span></div>
          </div>
          <Stills projectId={projectId} item={item} />
          <label className="gen-field">
            <span className="l">{t("generate.field.prompt")}<em>{t("generate.chars", { n: prompt.length })}</em></span>
            {/* Esc closes the dock with the box still focused: keep what was typed first */}
            <textarea value={prompt} rows={4} maxLength={music ? MUSIC_PROMPT_MAX : 2000} onChange={(e) => setPrompt(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Escape") commit(); }} />
          </label>
          {music && <LyricsField value={lyricsOf(x.music)} onCommit={(lyrics) => void pe.edit(item, { music: { lyrics, instrumental: !lyrics } })} />}
          <div className="gen-params">
            <span>{t("generate.field.model")}</span>
            <ModelSelect kind={item.kind} models={list} purpose={pe.models?.[item.kind].default ?? null} current={x.model} params={x.params} need={needOf(item, x.params, x.stage ?? "draft")} canvas={pe.canvas} records={pe.records} onPick={pickModel}
              priceFor={{ first: Boolean(item.first), last: Boolean(item.last), references: item.references?.length ?? 0, promptChars: x.prompt.length, ...(x.music ? { music: x.music } : {}) }} />
            {music ? (
              <>
                <span>{t("generate.field.duration")}</span>
                <div className="seg sm" role="radiogroup" aria-label={t("generate.field.duration")}>{seconds.map((s) => <button key={s} type="button" role="radio" aria-checked={x.music?.duration === s} className={x.music?.duration === s ? "on" : ""} onClick={() => void pe.edit(item, { music: { duration: s } })}>{t("generate.seconds", { n: String(s) })}</button>)}</div>
                {info?.exactDuration === false && <p className="gen-param-note">{t("generate.music.durationNote")}</p>}
                <span>{t("generate.music.vocals")}</span><span className="gen-param-text">{lyricsOf(x.music) ? t("generate.music.sung") : t("generate.music.instrumental")}</span>
                {info?.commercial === true && <><span>{t("generate.music.license")}</span><span className="gen-param-text">{t("generate.music.commercial")}{info.licenseNote ? <> · <span data-user-content="">{info.licenseNote}</span></> : ""}</span></>}
                {info?.commercial === null && <><span>{t("generate.music.license")}</span><span className="gen-param-text warn">{t("generate.tag.commercialUnconfirmed")}</span></>}
              </>
            ) : <OptionRows rows={optionRows(item.kind, info, x.params, before)} onPick={(key, value) => set({ [key]: value } as GenParams)} />}
            <span>{music ? t("generate.field.runs") : t("generate.field.versions")}</span>
            <div className="seg sm" role="radiogroup" aria-label={music ? t("generate.field.runs") : t("generate.field.versions")}>{[1, 2, 3, 4].map((n) => <button key={n} type="button" role="radio" aria-checked={x.takes === n} className={x.takes === n ? "on" : ""} onClick={() => void pe.edit(item, { takes: n })}>{n}</button>)}</div>
            {x.notes.map((n) => <p key={n} className="gen-param-note">{n}</p>)}
          </div>
          {x.error && <p className="gen-err">{t("generate.price.unknownWhy", { reason: x.error })}</p>}
        </div>
      </div>
      <footer className="gen-item-foot">
        {x.loading ? <b><i className="spin" /></b> : <Cost units={x.credits === null ? null : round2(x.credits * x.takes)} />}
        <button type="button" className="btn sm ghost" onClick={() => void pe.edit(item, { skip: !x.skip })}>{x.skip ? t("generate.item.restore") : t("generate.item.leaveOut")}</button>
        <button type="button" className="btn sm primary" onClick={back}>{t("generate.act.ok")}</button>
      </footer>
    </>
  );
}

function MadeTask({ projectId, plan, onBack, onClose }: DockTaskProps) {
  const sum = round2(plan.approvals.reduce((s, a) => s + a.total, 0));
  const state = plan.status === "running" ? <span className="gen-task-state run">{t("generate.making")}</span> : plan.status === "declined" ? <span className="gen-task-state muted">{t("generate.row.notMade")}</span> : <span className="gen-task-state ok">{t("generate.row.done")}</span>;
  return (
    <>
      <Nav back={t("generate.nav.all")} title={plan.title} chip={state} onBack={onBack} onClose={onClose} />
      <div className="gen-dock-body">
        <div className="gen-detail">
          <From plan={plan} text={plan.status === "declined" ? t("generate.row.declined") : t("generate.card.approved", { byAllowance: plan.approvals.some((a) => a.by === "allowance"), time: hhmm(plan.approvals[0]?.at), price: cost(sum), spent: fmt(plan.spent) })} />
          <Versions projectId={projectId} plan={plan} onLeave={onClose} />
          {plan.status !== "declined" && <p className="gen-fit">{t("generate.card.notHappy")}</p>}
        </div>
      </div>
    </>
  );
}

/**
 * One line per version of the approved items: progress, placing it or taking it back, retrying. Its picture finds it
 * among the media and its time on the timeline; finding it folds the dock away (`onLeave`), so it is not underneath.
 */
function Versions({ projectId, plan, onLeave }: { projectId: string; plan: PlanView; onLeave: () => void }) {
  const jobs = useEditor((s) => s.jobs);
  const pays = canPay(usePlans(projectId).limits);
  const [err, setErr] = useState<string | null>(null);
  // one action at a time: a second click on 撤销 / 重试 would act on a version already changed
  const [busy, setBusy] = useState<string | null>(null);
  const act = (takeId: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setErr(null);
    setBusy(takeId);
    void fn().then(() => refreshPlans(projectId, true)).catch((e: unknown) => setErr(errText(e))).finally(() => setBusy(null));
  };
  type Line = { item: PlanItemView; take: GenTake | null };
  const lines = plan.items.flatMap((item): Line[] => (item.status === "declined" ? [{ item, take: null }] : item.results.map((take) => ({ item, take })))).sort((a, b) => (a.take?.n ?? 0) - (b.take?.n ?? 0));
  return (
    <>
      <ul className="gen-lines">
        {lines.map(({ item, take }) => {
          if (!take) return <li key={item.id} className="gen-line static off"><Thumb projectId={projectId} kind={item.kind} /><span className="gen-line-main"><b data-user-content=""><Label item={item} /></b><span>{t("generate.item.notMade")}</span></span><span /></li>;
          const spot = item.placed.find((x) => x.takeId === take.id);
          const job = take.jobId ? jobs[take.jobId] : undefined;
          const making = ACTIVE.includes(take.status);
          const canPlace = item.placed.length > 0 || (item.at !== undefined && item.kind !== "music") || (item.kind === "music" && Boolean(item.place));
          // the second song of a music request came with the first, for one price
          const paid = take.from ? t("generate.price.included") : item.kind === "voice" && (take.billed ?? take.credits) === 0 ? t("generate.price.free") : moneyOf([item], take.billed ?? take.credits);
          return (
            <li key={take.id} className="gen-line static">
              {take.assetId && take.status === "done"
                ? item.kind === "music" || item.kind === "voice"
                  // a song or a read line is listened to right here, with the same player as the chat's line
                  ? <MusicPlay assetId={take.assetId} url={`/media/${projectId}/${take.assetId}`} name={item.kind === "voice" ? item.label : t("generate.song", { n: take.n })} />
                  : <button type="button" className="gen-th-btn" data-tip={t("generate.locate.inMedia")} onClick={() => { onLeave(); showInMedia([take.assetId!]); }}><Thumb projectId={projectId} kind={item.kind} assetId={take.assetId} /></button>
                : <Thumb projectId={projectId} kind={item.kind} />}
              <span className="gen-line-main">
                <b><span data-user-content=""><Label item={item} /></span>{item.kind === "voice" ? "" : ` · ${item.kind === "music" ? t("generate.song", { n: take.n }) : t("generate.version", { n: take.n })}`}</b>
                <span>
                  {making ? (job?.status === "running" && job.message ? taskWords(job.message, job.messageMsg) : take.status === "queued" ? t("task.queued") : t("generate.making"))
                    : take.status === "failed" ? `${taskWords(take.error, take.errorMsg) ?? t("generate.row.failedFallback")}${take.code === "after_paid" ? "" : t("task.notCharged")}`
                    : spot ? <>{t("generate.line.at")} <button type="button" className="gen-link inline" data-tip={t("generate.locate.onTimeline")} onClick={() => { onLeave(); showOnTimeline([take.assetId!]); }}>{mmss(spot.start)}</button> · {paid}</>
                    : <><button type="button" className="gen-link inline plain" data-tip={t("generate.locate.inMedia")} onClick={() => { onLeave(); showInMedia([take.assetId!]); }}>{t("generate.row.inMedia")}</button> · {paid}</>}
                </span>
                {making && <span className="gen-bar"><i style={{ width: `${Math.round((job?.status === "running" ? job.progress : 0.02) * 100)}%` }} /></span>}
                {take.placeError && <span className="warn">{taskWords(take.placeError, take.placeErrorMsg)}</span>}
              </span>
              <span className="gen-line-acts">
                {making && <span className="pct">{job?.status === "running" ? `${Math.round(job.progress * 100)}%` : ""}</span>}
                {take.status === "done" && spot && <button type="button" className="btn sm ghost" disabled={busy !== null} onClick={() => act(take.id, () => takeBack(projectId, take.id))}>{busy === take.id ? <i className="spin" /> : <I.undo size={12} />}{t("generate.act.undo")}</button>}
                {take.status === "done" && !spot && take.assetId && canPlace && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => act(take.id, () => genApi.use(projectId, take.id))}>{busy === take.id && <i className="spin" />}{t("generate.act.use")}</button>}
                {take.status === "failed" && retryable(take) && <button type="button" className="btn sm" disabled={busy !== null} onClick={() => (pays ? act(take.id, () => genApi.retry(projectId, take.id)) : setErr(WINDOW_HINT))}>{busy === take.id ? <i className="spin" /> : <I.redo size={12} />}{t("task.retry")}</button>}
              </span>
            </li>
          );
        })}
      </ul>
      {err && <p className="gen-err">{err}</p>}
    </>
  );
}
