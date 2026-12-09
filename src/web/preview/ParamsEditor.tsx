import type { ReactNode } from "react";
import { t } from "../../core/i18n/index.ts";
import { rankingOf } from "../../core/visuals/charts.ts";
import { PLACEMENTS } from "../../core/visuals/html.ts";

/** Fields of a chart or packaging card; edits return new params (never mutate). */

type Params = Record<string, unknown>;
interface Item { label: string; value: number; note?: string }

const str = (v: unknown) => (typeof v === "string" ? v : "");

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="vz-field" title={hint ? t("editor.params.fieldTip", { label, hint }) : undefined}><span>{label}</span>{children}</label>;
}

function Text({ label, hint, value, max, onChange, placeholder }: { label: string; hint?: string; value: string; max: number; onChange: (v: string) => void; placeholder?: string }) {
  return <Field label={label} hint={hint}><input value={value} maxLength={max} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></Field>;
}

function Placement({ params, set, allowFull = true }: { params: Params; set: (p: Params) => void; allowFull?: boolean }) {
  const place = str(params.placement) || "auto";
  return (
    <div className="vz-row">
      <Field label={t("editor.params.position")} hint={t("editor.params.positionHint")}>
        <select value={place} onChange={(e) => set({ ...params, placement: e.target.value })}>
          {PLACEMENTS.filter((p) => allowFull || p.id !== "full").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      {place === "full" && (
        <Field label={t("editor.params.background")} hint={t("editor.params.backgroundHint")}>
          <select value={str(params.bg) || "dim"} onChange={(e) => set({ ...params, bg: e.target.value })}>
            <option value="dim">{t("editor.params.bgDim")}</option>
            <option value="solid">{t("editor.params.bgSolid")}</option>
          </select>
        </Field>
      )}
    </div>
  );
}

/** Bar order and ranks; shows what the chart will do (a TOP / 排行 title already sorts high to low with ranks). */
function Ranking({ params, set }: { params: Params; set: (patch: Params) => void }) {
  const { sort, rank } = rankingOf({ title: str(params.title), sort: params.sort as "none" | "desc" | "asc" | undefined, rank: typeof params.rank === "boolean" ? params.rank : undefined });
  return (
    <div className="vz-row">
      <Field label={t("editor.params.sort")} hint={t("editor.params.sortHint")}>
        <select value={sort} onChange={(e) => set({ sort: e.target.value })}>
          <option value="none">{t("editor.params.sortNone")}</option>
          <option value="desc">{t("editor.params.sortDesc")}</option>
          <option value="asc">{t("editor.params.sortAsc")}</option>
        </select>
      </Field>
      <label className="vz-check" title={t("editor.params.rankTip")}>
        <input type="checkbox" checked={rank} onChange={(e) => set({ rank: e.target.checked })} />{t("editor.params.rank")}
      </label>
    </div>
  );
}

function ItemsEditor({ items, timeline, onChange }: { items: Item[]; timeline: boolean; onChange: (items: Item[]) => void }) {
  const set = (i: number, patch: Partial<Item>) => onChange(items.map((it, k) => (k === i ? { ...it, ...patch } : it)));
  return (
    <div className="vz-items">
      {items.map((it, i) => (
        <div className="vz-item" key={i}>
          <input className="lab" value={it.label} maxLength={timeline ? 12 : 24} placeholder={timeline ? t("editor.params.itemYear") : t("editor.params.itemName")} onChange={(e) => set(i, { label: e.target.value })} aria-label={t("editor.params.itemNameLabel", { n: i + 1 })} />
          {timeline
            ? <input className="note" value={it.note ?? ""} maxLength={30} placeholder={t("editor.params.itemNote")} onChange={(e) => set(i, { note: e.target.value })} aria-label={t("editor.params.itemNoteLabel", { n: i + 1 })} />
            : <input className="val" type="number" step="any" value={Number.isFinite(it.value) ? it.value : 0} onChange={(e) => set(i, { value: Number(e.target.value) })} aria-label={t("editor.params.itemValueLabel", { n: i + 1 })} />}
          <button className="vz-x" disabled={items.length <= 1} onClick={() => onChange(items.filter((_, k) => k !== i))} title={t("editor.params.itemRemove")} aria-label={t("editor.params.itemRemove")}>×</button>
        </div>
      ))}
      {items.length < 8 && <button className="chip link" onClick={() => onChange([...items, { label: "", value: 0 }])} title={t("editor.params.itemAddTip")}>{t("editor.params.itemAdd")}</button>}
    </div>
  );
}

export function ParamsEditor({ template, params, onChange }: { template: string; params: Params; onChange: (p: Params) => void }) {
  const set = (patch: Params) => onChange({ ...params, ...patch });
  if (["counter", "bar", "line", "donut", "compare", "timeline"].includes(template)) {
    const items = (Array.isArray(params.items) ? params.items : []) as Item[];
    return (
      <div className="vz-form">
        <Text label={t("editor.params.title")} value={str(params.title)} max={40} onChange={(v) => set({ title: v })} placeholder={t("editor.params.titleExample")} />
        {template !== "counter" && <Text label={t("editor.params.subtitle")} hint={t("editor.params.subtitleHint")} value={str(params.subtitle)} max={80} onChange={(v) => set({ subtitle: v || undefined })} placeholder={t("editor.params.optional")} />}
        <ItemsEditor items={items.length ? items : [{ label: "", value: 0 }]} timeline={template === "timeline"} onChange={(next) => set({ items: next })} />
        {template !== "timeline" && (
          <div className="vz-row">
            <Text label={t("editor.params.prefix")} hint={t("editor.params.prefixHint")} value={str(params.prefix)} max={4} onChange={(v) => set({ prefix: v })} />
            <Text label={t("editor.params.unit")} hint={t("editor.params.unitHint")} value={str(params.unit)} max={6} onChange={(v) => set({ unit: v })} />
          </div>
        )}
        {template === "bar" && <Ranking params={params} set={set} />}
        <Placement params={params} set={onChange} />
        <Field label={t("editor.params.surface")} hint={t("editor.params.surfaceHint")}>
          <select value={str(params.surface) || "auto"} onChange={(e) => set({ surface: e.target.value })}>
            <option value="auto">{t("editor.params.surfaceAuto")}</option>
            <option value="scrim">{t("editor.params.surfaceScrim")}</option>
            <option value="clear">{t("editor.params.surfaceClear")}</option>
            <option value="card">{t("editor.params.surfaceCard")}</option>
          </select>
        </Field>
        {params.surface === "clear" && <p className="vz-note">{t("editor.params.surfaceNote")}</p>}
      </div>
    );
  }
  if (template === "title") return (
    <div className="vz-form">
      <Text label={t("editor.params.title")} value={str(params.title)} max={40} onChange={(v) => set({ title: v })} />
      <Text label={t("editor.params.subtitle")} value={str(params.subtitle)} max={60} onChange={(v) => set({ subtitle: v || undefined })} placeholder={t("editor.params.optional")} />
      <Text label={t("editor.params.kicker")} hint={t("editor.params.kickerHint")} value={str(params.kicker)} max={20} onChange={(v) => set({ kicker: v || undefined })} placeholder={t("editor.params.optional")} />
      <Placement params={params} set={onChange} />
    </div>
  );
  if (template === "lowerthird") return (
    <div className="vz-form">
      <Text label={t("editor.params.name")} value={str(params.name)} max={24} onChange={(v) => set({ name: v })} />
      <Text label={t("editor.params.role")} value={str(params.role)} max={40} onChange={(v) => set({ role: v || undefined })} placeholder={t("editor.params.optional")} />
      <Field label={t("editor.params.position")}><select value={str(params.side) || "left"} onChange={(e) => set({ side: e.target.value })}><option value="left">{t("editor.params.sideLeft")}</option><option value="right">{t("editor.params.sideRight")}</option></select></Field>
    </div>
  );
  if (template === "chapter") return (
    <div className="vz-form">
      <div className="vz-row"><Text label={t("editor.params.index")} value={str(params.index) || "01"} max={6} onChange={(v) => set({ index: v })} /><Text label={t("editor.params.title")} value={str(params.title)} max={30} onChange={(v) => set({ title: v })} /></div>
      <Text label={t("editor.params.subtitle")} value={str(params.subtitle)} max={60} onChange={(v) => set({ subtitle: v || undefined })} placeholder={t("editor.params.optional")} />
    </div>
  );
  if (template === "emphasis") return (
    <div className="vz-form">
      <Text label={t("editor.params.quote")} value={str(params.text)} max={40} onChange={(v) => set({ text: v })} />
      <Text label={t("editor.params.highlight")} hint={t("editor.params.highlightHint")} value={str(params.highlight)} max={20} onChange={(v) => set({ highlight: v || undefined })} placeholder={t("editor.params.optional")} />
      <Placement params={params} set={onChange} />
    </div>
  );
  if (template === "list") {
    const items = (Array.isArray(params.items) ? params.items : []) as string[];
    return (
      <div className="vz-form">
        <Text label={t("editor.params.title")} value={str(params.title)} max={30} onChange={(v) => set({ title: v })} />
        <div className="vz-items">
          {items.map((it, i) => (
            <div className="vz-item" key={i}>
              <input className="lab wide" value={it} maxLength={36} onChange={(e) => set({ items: items.map((x, k) => (k === i ? e.target.value : x)) })} aria-label={t("editor.params.listItemLabel", { n: i + 1 })} />
              <button className="vz-x" disabled={items.length <= 1} onClick={() => set({ items: items.filter((_, k) => k !== i) })} title={t("editor.params.listRemove")} aria-label={t("editor.params.listRemove")}>×</button>
            </div>
          ))}
          {items.length < 6 && <button className="chip link" onClick={() => set({ items: [...items, ""] })}>{t("editor.params.listAdd")}</button>}
        </div>
        <Placement params={params} set={onChange} />
      </div>
    );
  }
  return null;
}
