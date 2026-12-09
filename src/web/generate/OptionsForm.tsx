import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fitParams, OVERSEAS, type ModelInfo } from "../../core/generate/models.ts";
import type { OptionRow, OptionValue } from "../../core/generate/options.ts";
import type { GenKind, GenParams } from "../../core/generate/plan.ts";
import { priceOf, recommend, tierOf, type Need, type Records } from "../../core/generate/recommend.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { approxCost, cost } from "../keys/cost.ts";
import { useLayer } from "../ui/layers.ts";
import { genApi, type PriceContext } from "./api.ts";
import { Chev } from "./parts.tsx";
import { placeMenu, type Place } from "./menu-place.ts";

/**
 * Choosing a model and its options (docs/research/2026-10-30-generation-dock.md §2.4): the model is a plain dropdown
 * that starts on the recommended one, each model priced for this item; clarity, seconds, ratio and sound are the
 * standard choices, the ones the model lacks struck out, rows a model switch changed marked.
 */

export interface ModelSelectProps {
  kind: GenKind;
  models: readonly ModelInfo[];
  /** the account's default model for the kind */
  purpose: string | null;
  current: string;
  params: GenParams;
  need: Need;
  canvas: { width: number; height: number };
  records?: Records | null;
  onPick: (m: ModelInfo) => void;
  /**
   * scroll the panel so the open list shows whole (default): off where scrolling would move something else with it —
   * the canvas, whose React Flow container must not scroll
   */
  bringIntoView?: boolean;
  /**
   * what else the item's price depends on (stills, references, words): given, the open list asks the platform for each
   * model's price as the card would show it; until it answers, and without it, prices come from the model table
   */
  priceFor?: PriceContext;
}

const tagsOf = (m: ModelInfo, kind: GenKind, purpose: string | null): Array<{ text: string; warn?: boolean }> => [
  ...(OVERSEAS.has(m.key) ? [{ text: t("generate.tag.overseas"), warn: true }] : []),
  ...(kind === "video" && m.params && !m.params.some((p) => p.name === "audio") ? [{ text: t("generate.tag.noSound") }] : []),
  ...(m.commercial === null ? [{ text: t("generate.tag.commercialUnconfirmed"), warn: true }] : m.commercial === false ? [{ text: t("generate.tag.personalOnly"), warn: true }] : []),
  ...(m.key === purpose ? [{ text: t("generate.tag.platformDefault") }] : []),
];

export function ModelSelect({ kind, models, purpose, current, params, need, canvas, records, onPick, bringIntoView = true, priceFor }: ModelSelectProps) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place>({ up: false });
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // Esc and a press outside close it, through the shared layer stack (src/web/ui/layers.ts)
  useLayer(open, () => setOpen(false), box, { outside: true });
  // in a panel that scrolls the list opens below and the panel scrolls to show it (unless told not to); where nothing
  // may scroll (a generation box on the canvas) it opens on the side with room, cut to fit (menu-place.ts)
  useLayoutEffect(() => {
    if (!open) { setPlace({ up: false }); return; }
    const button = box.current?.firstElementChild;
    const list = menu.current;
    if (!button || !list) return;
    const next = placeMenu(button, list.offsetHeight, bringIntoView);
    setPlace(next);
    if (bringIntoView && !next.up && next.maxHeight === undefined) requestAnimationFrame(() => list.scrollIntoView({ block: "nearest" }));
  }, [open, bringIntoView]);
  const recommended = useMemo(() => recommend(need, models, { canvas, purpose, ...(records ? { records } : {}) }).pick?.model, [need, models, canvas, purpose, records]);
  // every model once, priced at this item's options as that model would make them
  const rows = useMemo(() => models.map((m) => {
    const fitted = kind === "music" ? {} : fitParams(m, kind, params, canvas).params;
    const price = priceOf(m, kind, fitted);
    return { m, fitted, credits: price.credits, approx: price.approx, final: kind === "video" && tierOf(m.key) === "final" };
  }).sort((a, b) => Number(b.m.key === recommended) - Number(a.m.key === recommended) || (a.credits ?? Infinity) - (b.credits ?? Infinity)), [models, kind, params, canvas, recommended]);
  // the platform's prices for this item (with its references…), asked when the list opens
  const [quoted, setQuoted] = useState<Record<string, number | null>>({});
  const ask = JSON.stringify(priceFor ? [kind, priceFor, rows.map((r) => [r.m.key, r.fitted])] : null);
  useEffect(() => {
    if (!open || !priceFor) return;
    let live = true;
    genApi.estimate({ kind, rows: rows.map((r) => ({ model: r.m.key, params: r.fitted })), ...priceFor })
      .then((r) => { if (live) setQuoted(r.prices); }, (e: unknown) => console.warn("model list prices not asked; showing the price list", e));
    return () => { live = false; };
    // asked again only when what it depends on changes (ask is its key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ask]);
  const groups = kind === "video" ? [{ name: t("generate.tier.draft"), rows: rows.filter((r) => !r.final) }, { name: t("generate.tier.final"), rows: rows.filter((r) => r.final) }] : [{ name: "", rows }];
  const info = models.find((m) => m.key === current);
  if (models.length < 2) return <span className="gen-select-btn static">{info?.name ?? current}</span>;
  return (
    <div className="gen-select" ref={box}>
      <button type="button" className={`gen-select-btn ${open ? "open" : ""}`} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)} title={t("generate.model.switchTip")}>
        {info?.name ?? current}
        {current === recommended && <span className="tag-s rec">{t("generate.tag.recommended")}</span>}
        {info && tagsOf(info, kind, null).filter((t) => t.warn).map((t) => <span key={t.text} className="tag-s warn">{t.text}</span>)}
        <Chev dir="down" size={12} />
      </button>
      {open && (
        <div className={`gen-select-menu ${place.up ? "gen-select-up" : ""}`} ref={menu} role="listbox" aria-label={t("generate.field.model")} style={place.maxHeight ? { maxHeight: place.maxHeight } : undefined}>
          {groups.filter((g) => g.rows.length).map((g) => (
            <Fragment key={g.name || "all"}>
              {g.name && <div className="grp">{g.name}</div>}
              {g.rows.map(({ m, credits: listed, approx }) => {
                const credits = quoted[m.key] ?? listed;
                return (
                <button key={m.key} type="button" role="option" aria-selected={m.key === current} className="opt" onClick={() => { setOpen(false); if (m.key !== current) onPick(m); }}>
                  {m.key === current ? <I.check size={13} /> : <span />}
                  <span className="n">{m.name}{m.key === recommended && <span className="tag-s rec">{t("generate.tag.recommended")}</span>}{tagsOf(m, kind, purpose).map((tag) => <span key={tag.text} className={`tag-s ${tag.warn ? "warn" : ""}`}>{tag.text}</span>)}</span>
                  {/* in the app's unit (keys/cost.ts): 积分 on the platform, $ with own keys */}
                  <span className="p">{credits === null ? "—" : approx ? approxCost(credits) : cost(credits)}</span>
                </button>
                );
              })}
            </Fragment>
          ))}
          <p className="foot">{t("generate.model.priceFoot")}</p>
        </div>
      )}
    </div>
  );
}

/** The standard choices, one row each: clarity, seconds, ratio, sound… */
export function OptionRows({ rows, onPick, disabled }: { rows: OptionRow[]; onPick: (key: OptionRow["key"], value: OptionValue) => void; disabled?: boolean }) {
  return (
    <>
      {rows.map((r) => (
        <Fragment key={r.key}>
          <span className={r.changed ? "changed" : ""} title={r.changed ? t("generate.option.changed") : undefined}>{r.label}</span>
          {r.text ? <span className="gen-param-text">{r.text}</span> : (
            <div className="seg sm" role="radiogroup" aria-label={r.label}>
              {r.choices.map((c) => (
                <button key={String(c.value)} type="button" role="radio" aria-checked={r.current === c.value} className={r.current === c.value ? "on" : ""} disabled={disabled || c.off}
                  title={c.off ? t("generate.option.unavailable") : undefined} onClick={() => { if (r.current !== c.value) onPick(r.key, c.value); }}>
                  {c.label}{c.extra && <small>{c.extra}</small>}
                </button>
              ))}
            </div>
          )}
        </Fragment>
      ))}
    </>
  );
}
