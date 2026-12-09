import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CANVAS_SECONDS, GEN_ASPECTS, genCardSize, refProblemText, type CanvasDraft, type CanvasItem, type GenAspect } from "../../core/canvas/model.ts";
import type { ProjectAnchor } from "../../core/canvas/anchors.ts";
import { ANCHOR_DRAG } from "./assetsApi.ts";
import { I } from "../components/icons.tsx";
import { mediaUrl } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import type { GenKind } from "./draft.ts";
import { canvasGen, type CanvasModels, type Quote } from "./genApi.ts";
import { IMAGE_DEFAULT } from "../../core/generate/models.ts";
import type { GenParams } from "../../core/generate/plan.ts";
import type { Need } from "../../core/generate/recommend.ts";
import { ModelSelect } from "../generate/OptionsForm.tsx";
import type { PriceContext } from "../generate/api.ts";
import "../generate/generate.css";
import { canPay, WINDOW_HINT } from "../generate/window.ts";
import { approxCost, costSource } from "../keys/cost.ts";
import { fmt, t } from "../../core/i18n/index.ts";

/**
 * 生成框（照 TapNow 图四）：挂在占位卡旁边（下方放不下就上方），跟着画布走，屏幕上的大小不随缩放。
 * 第一行是参考缩略图（占位卡连着的那几张，Shift 点画布上的卡加减）和「参考 2 / 最多 4」；中间写要什么；
 * 最下面一行是种类、模型、时长或比例、出几个，右边是价钱和圆的发送键。
 * 框里的东西都记在占位卡上（停手一会儿、或关掉时存），关掉卡留着，再点卡回来都在。
 * 花积分的（图片、视频）点发送就是在窗口里确认，按按钮上的价钱做；价钱变了就说新价钱，不做。代码视频、文本只花 token。
 */

export type { GenKind };
export const GEN_KINDS: Array<{ kind: GenKind; name: string; desc: string; paid: boolean; icon: keyof typeof I }> = [
  // the words in the interface language (a language switch reloads the page, so module level is fine here)
  { kind: "text", name: t("canvas.kind.text"), desc: t("canvas.kindDesc.text"), paid: false, icon: "text" },
  { kind: "image", name: t("canvas.kind.image"), desc: t("canvas.kindDesc.image"), paid: true, icon: "image" },
  { kind: "video", name: t("canvas.kind.video"), desc: t("canvas.kindDesc.video"), paid: true, icon: "film" },
  { kind: "code", name: t("canvas.kind.code"), desc: t("canvas.kindDesc.code"), paid: false, icon: "wand" },
];
/** 「花积分」/「花 API 费用」/「只花 token」：菜单里每一种旁边那句，按谁付钱说（src/web/keys/cost.ts） */
export const kindCost = (k: { paid: boolean }): string => (!k.paid ? t("canvas.costToken") : costSource() === "keys" ? t("canvas.costApi") : t("canvas.costCredits"));
const SECONDS: number[] = [...CANVAS_SECONDS];
/** 停手多久把框里的东西存进占位卡 */
const SAVE_AFTER_MS = 600;

/** 存进占位卡的改动：框里的东西、种类（换种类卡的大小跟着变）、参考 */
export interface DraftPatch { draft?: CanvasDraft; kind?: GenKind; w?: number; h?: number; from?: string[] }

interface Props {
  pid: string;
  /** 这张占位卡 */
  card: CanvasItem;
  /** 它连着的参考卡（画布上还在的） */
  refs: CanvasItem[];
  /** 本片资产：钉住的总带上；从资产库拖进来的点名带上 */
  anchors: ProjectAnchor[];
  onSave: (patch: DraftPatch) => Promise<boolean>;
  onClose: () => void;
  onStarted: (items: string[]) => void;
}

const DEFAULT_FRAME = { width: 1920, height: 1080 };

let modelsOnce: Promise<CanvasModels | null> | null = null;
const loadModels = (): Promise<CanvasModels | null> => (modelsOnce ??= canvasGen.models().catch(() => { modelsOnce = null; return null; }));

function Picker<T extends string | number>({ label, value, options, onChange, show }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; show?: (v: T) => string }) {
  return (
    <label className="cnv-pick" title={label}>
      <span className="sr-only">{label}</span>
      <select value={String(value)} onChange={(e) => onChange(options.find((o) => String(o) === e.target.value) ?? value)}>
        {options.map((o) => <option key={String(o)} value={String(o)}>{show ? show(o) : String(o)}</option>)}
      </select>
      <I.back size={11} className="cnv-pick-caret" />
    </label>
  );
}

export function GenBar({ pid, card, refs, anchors, onSave, onClose, onStarted }: Props) {
  const toast = useEditor((s) => s.toast);
  const kind = card.kind as GenKind;
  const [d, setD] = useState<CanvasDraft>(() => card.draft!);
  const riding = useMemo(() => anchors.filter((a) => a.pinned || d.anchors.includes(a.id)), [anchors, d.anchors]);
  const [models, setModels] = useState<CanvasModels | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const paid = kind === "image" || kind === "video";
  // a reference the server would not use is greyed with its reason and not counted (nothing dropped quietly)
  const problems = useMemo(() => new Map(refs.map((r) => [r.id, refProblemText(kind, r)])), [refs, kind]);
  const usable = useMemo(() => refs.filter((r) => !problems.get(r.id)), [refs, problems]);

  // what is in the bar goes onto the placeholder card: a moment after typing stops, and when the bar closes
  const unsaved = useRef<CanvasDraft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // the latest onSave, so flush stays the same function (the unmount save must run once, not on every render)
  const save = useRef(onSave);
  save.current = onSave;
  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    const next = unsaved.current;
    unsaved.current = null;
    return next ? save.current({ draft: next }) : true;
  }, []);
  const change = (patch: Partial<CanvasDraft>) => {
    setD((old) => {
      const next = { ...old, ...patch };
      unsaved.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS);
      return next;
    });
  };
  useEffect(() => () => { void flush(); }, [flush]);
  const close = () => { void flush(); onClose(); };

  const setKind = (k: GenKind) => {
    if (k === kind) return;
    const size = genCardSize(k, d.aspect);
    const next = { ...d, model: undefined } as CanvasDraft;
    delete next.model;
    unsaved.current = null;
    clearTimeout(timer.current);
    setD(next);
    setProblem(null);
    void onSave({ kind: k, ...size, draft: next });
  };
  const setAspect = (aspect: GenAspect) => {
    const next = { ...d, aspect };
    unsaved.current = null;
    clearTimeout(timer.current);
    setD(next);
    void onSave({ ...genCardSize(kind, aspect), draft: next });
  };

  useEffect(() => { box.current?.focus(); }, [card.id]);
  useEffect(() => { if (paid) void loadModels().then(setModels); }, [paid]);

  const ask = useMemo(() => ({
    kind, refs: card.from, anchors: d.anchors, prompt: d.prompt.trim() || t("canvas.notWritten"), count: d.count, aspect: d.aspect, seconds: d.seconds,
    ...(d.model ? { model: d.model } : {}), draft: card.id,
  }), [kind, card.from, card.id, d]);
  // the price on the send key: asked again (free) whenever what would be made changes; the words do not change it much
  const priceKey = JSON.stringify({ ...ask, prompt: Math.ceil(d.prompt.length / 200) });
  useEffect(() => {
    if (!paid) { setQuote({ total: 0, tokenOnly: true }); return; }
    setQuote(null);
    const t = setTimeout(() => { void canvasGen.quote(pid, ask).then(setQuote); }, 250);
    return () => clearTimeout(t);
  }, [pid, paid, priceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const shelf = kind === "image" ? models?.image : kind === "video" ? models?.video : undefined;
  // what the dropdown prices each model at: the same options the server asks for (src/server/canvas/paid.ts)
  const paidKind = kind === "image" || kind === "video" ? kind : null;
  const pictures = usable.filter((r) => r.kind === "image").length;
  const want = useMemo<GenParams | null>(() => (paidKind === "video" ? { duration: d.seconds, aspect_ratio: d.aspect, audio: false } : paidKind === "image" ? { size: d.aspect, resolution: IMAGE_DEFAULT.resolution, quality: IMAGE_DEFAULT.quality } : null), [paidKind, d.seconds, d.aspect]);
  const need = useMemo<Need | null>(() => (paidKind && want ? { kind: paidKind, stage: "final", params: want, stills: pictures > 0, ...(paidKind === "video" && pictures > 0 ? { frames: true } : {}) } : null), [paidKind, want, pictures]);
  const frame = useEditor((s) => s.project?.settings) ?? DEFAULT_FRAME;
  // each model's price asked of the platform with this bar's pictures and words, like the price on the send key
  // (src/server/canvas/paid.ts: a video takes the pictures as first and last frame, a picture as references)
  const promptChars = d.prompt.trim().length;
  const priceFor = useMemo<PriceContext>(() => (paidKind === "video" ? { first: pictures > 0, last: pictures > 1, promptChars } : { references: pictures, promptChars }), [paidKind, pictures, promptChars]);
  // a picture's limit depends on the model: until the quote says it, no number (never a wrong one first)
  const maxRefs: number | null = kind === "video" ? 2 : kind === "image" ? quote?.maxRefs ?? null : kind === "code" ? 6 : 4;
  const over = maxRefs !== null && usable.length > maxRefs;
  const unused = refs.length - usable.length;
  const price = !paid ? t("canvas.costToken") : quote?.total != null ? approxCost(quote.total) : quote?.error ? t("canvas.noPrice") : t("canvas.pricing");
  // spending only counts from the app window: elsewhere the send key gives way to the same hint the generation dock shows
  const away = paid && !canPay(quote);
  const canSend = !busy && d.prompt.trim().length > 0 && !over && !away && (!paid || quote?.total != null);

  const send = async () => {
    if (!canSend) return;
    setBusy(true);
    setProblem(null);
    try {
      // the card holds exactly what is sent (the server checks the two agree)
      if (!(await flush())) return;
      const r = await canvasGen.generate(pid, { ...ask, prompt: d.prompt.trim(), ...(paid ? { expectTotal: quote!.total! } : {}) });
      onStarted(r.items);
      onClose();
    } catch (e) {
      const err = e as Error & { code?: string; total?: number };
      if (err.code === "price_changed" && typeof err.total === "number") setQuote((q) => ({ ...(q ?? {}), total: err.total! }));
      setProblem(err.message);
      if (err.code === "window_only") toast({ tone: "info", text: WINDOW_HINT });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="cnv-gen nodrag nopan nowheel"
      onDragOver={(e) => { if (e.dataTransfer.types.includes(ANCHOR_DRAG)) { e.preventDefault(); e.stopPropagation(); } }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(ANCHOR_DRAG);
        if (!id) return;
        e.preventDefault();
        e.stopPropagation();
        if (!d.anchors.includes(id)) change({ anchors: [...d.anchors, id] });
      }}
      role="dialog" aria-label={t("canvas.generateDialog", { kind: GEN_KINDS.find((k) => k.kind === kind)!.name })} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") close(); }}>
      <div className="cnv-gen-refs">
        {refs.map((r) => (
          <span key={r.id} className={`cnv-ref${problems.get(r.id) ? " off" : ""}`} title={problems.get(r.id) ?? r.text ?? t("canvas.refDefault")}>
            {r.media && r.kind !== "audio" ? <img src={r.kind === "image" ? mediaUrl(pid, r.media) : mediaUrl(pid, r.media, "poster.jpg")} alt="" /> : <span className="cnv-ref-text">{(r.text ?? "").slice(0, 8) || t("canvas.refCard")}</span>}
            <button type="button" aria-label={t("canvas.dropRef")} onClick={() => void onSave({ from: card.from.filter((f) => f !== r.id) })}><I.close size={10} /></button>
          </span>
        ))}
        {riding.map((a) => (
          <span key={a.id} className="cnv-asset" title={a.pinned ? t("canvas.pinnedAssetTip") : t("canvas.draggedAssetTip")}>
            {a.pinned ? <I.target size={11} /> : <I.sparkle size={11} />}{a.name}
            {!a.pinned && <button type="button" aria-label={t("canvas.dropAsset", { name: a.name })} onClick={() => change({ anchors: d.anchors.filter((x) => x !== a.id) })}><I.close size={9} /></button>}
          </span>
        ))}
        <span className="cnv-ref add" title={t("canvas.addRef")} aria-label={t("canvas.addRef")}><I.plus size={14} /></span>
        <span className={`cnv-gen-count${over ? " warn" : ""}`}>
          {usable.length ? (maxRefs === null ? t("canvas.refs", { n: usable.length }) : t("canvas.refsMax", { n: usable.length, max: maxRefs })) : t("canvas.noRefsOk")}
          {kind === "video" && usable.length > 0 && t("canvas.framesHint")}
          {unused > 0 && <span className="cnv-unused">{t("canvas.unusedRefs", { n: unused, why: fmt.list([...new Set(refs.map((r) => problems.get(r.id)).filter((x): x is string => !!x))]) })}</span>}
        </span>
        <span className="spacer" />
        <button type="button" className="icon-btn ghost sm cnv-gen-close" aria-label={t("canvas.barClose")} title={t("canvas.barCloseTip")} onClick={close}><I.close size={14} /></button>
      </div>
      {d.note && <p className="cnv-gen-ai"><I.sparkle size={12} />{t("canvas.aiNote", { note: d.note.replace(/[\u3002.\uFF01!\uFF1B;\uFF0C,\s]+$/, "") })}</p>}
      <textarea
        ref={box}
        className="cnv-gen-prompt"
        aria-label={t("canvas.whatLabel")}
        rows={2}
        placeholder={kind === "text" ? t("canvas.placeholder.text") : kind === "code" ? t("canvas.placeholder.code") : t("canvas.placeholder.picture")}
        value={d.prompt}
        onChange={(e) => change({ prompt: e.target.value })}
        // same as the chat box: ↩ sends, ⇧↩ is a new line; ↩ while an input method is choosing characters does neither
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void send(); } }}
      />
      {(problem || over) && <p className="cnv-gen-warn" role="alert">{over ? t("canvas.tooManyRefs", { max: maxRefs!, extra: usable.length - maxRefs! }) : problem}</p>}
      <div className="cnv-gen-row">
        <Picker label={t("canvas.pickKind")} value={kind} options={GEN_KINDS.map((k) => k.kind)} onChange={setKind} show={(k) => GEN_KINDS.find((x) => x.kind === k)!.name} />
        <span className="cnv-sep" />
        {shelf && shelf.models.length > 0 && paidKind && (
          // the dock's model list: each model priced at these options; inside the canvas it neither scrolls the canvas nor opens off-screen
          <ModelSelect kind={paidKind} models={shelf.models} purpose={shelf.default} current={d.model ?? quote?.model ?? shelf.default ?? shelf.models[0]!.key}
            params={want!} need={need!} canvas={frame} onPick={(m) => change({ model: m.key })} bringIntoView={false} priceFor={priceFor} />
        )}
        {(kind === "video" || kind === "code") && <Picker label={t("canvas.pickLength")} value={d.seconds} options={SECONDS} onChange={(seconds) => change({ seconds })} show={(s) => t("canvas.seconds", { n: s })} />}
        {kind !== "text" && <Picker label={t("canvas.pickAspect")} value={d.aspect} options={GEN_ASPECTS} onChange={setAspect} />}
        <div className="seg sm cnv-gen-count-pick" role="radiogroup" aria-label={t("canvas.countPick")} title={t("canvas.countPick")}>
          {([1, 2] as const).map((n) => <button type="button" key={n} role="radio" aria-checked={d.count === n} className={d.count === n ? "on" : ""} onClick={() => change({ count: n })}>{t("canvas.countN", { n })}</button>)}
        </div>
        <span className="spacer" />
        <span className="cnv-gen-price">{price}</span>
        {away ? <span className="cnv-window"><I.lock size={12} />{WINDOW_HINT}</span> : (
          <button type="button" className="cnv-send" disabled={!canSend} aria-label={t("canvas.send", { price })} title={t("canvas.sendTip", { price })} onClick={() => void send()}>
            {busy ? <i className="spin" /> : <I.send size={15} />}
          </button>
        )}
      </div>
    </div>
  );
}
