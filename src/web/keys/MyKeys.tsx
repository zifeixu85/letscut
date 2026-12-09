import { useEffect, useState } from "react";
import { fmt, t } from "../../core/i18n/index.ts";
import { usdToUnits, unitsToUsd } from "../../core/keys/units.ts";
import { api } from "../lib/api.ts";
import { CAP_NAME, keysApi, savedHint, type KeysState, type KeyVendor } from "./api.ts";
import "./keys.css";

/**
 * 「设置 › 我的 Key」 (docs/keys.md): one row per service. A saved key shows 「可用」 and keeps its other actions behind
 * ⋯; an empty one has a single 「填 Key」. Saving checks the key with the service first (free) and stores it in this
 * Mac's Keychain; the page never sees it again, only its last four characters.
 */

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** the three most people need first; the rest fold away in the first-run guide */
const FIRST = ["evolink", "elevenlabs", "heygen"];
/** two services start with E: ElevenLabs shows its own 「11」 */
const BADGE: Record<string, string> = { elevenlabs: "11" };

function KeyForm({ v, onSaved, onCancel }: { v: KeyVendor; onSaved: () => void; onCancel: () => void }) {
  const [key, setKey] = useState("");
  const [region, setRegion] = useState<"cn" | "intl" | undefined>(savedHint(v)?.region ?? (v.regions.length ? "intl" : undefined));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await keysApi.save(v.id, key.trim(), region);
      if (r.ok) { setMsg({ ok: true, text: r.models.length ? t("keys.works", { models: fmt.list(r.models.slice(0, 6)) }) : t("keys.ok") }); setKey(""); onSaved(); }
      else setMsg({ ok: false, text: r.message });
    } catch (e) { setMsg({ ok: false, text: errText(e) }); } finally { setBusy(false); }
  };
  return (
    <div className="keys-form">
      {v.regions.length > 0 && (
        <div className="keys-region">
          <span className="muted small">{t("keys.region")}</span>
          <div className="seg" role="radiogroup" aria-label={t("keys.regionAria", { name: v.name })}>
            {v.regions.map((r) => <button key={r} type="button" role="radio" aria-checked={region === r} className={region === r ? "on" : ""} onClick={() => setRegion(r)}>{r === "cn" ? t("keys.regionCn") : t("keys.regionIntl")}</button>)}
          </div>
        </div>
      )}
      <div className="keys-input">
        <input id={`key-${v.id}`} className="field" type="password" autoComplete="off" spellCheck={false} placeholder={t("keys.paste", { name: v.name })} value={key}
          onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && key.trim()) void save(); }} aria-label={t("keys.keyAria", { name: v.name })} />
        <button type="button" className="btn sm primary" disabled={!key.trim() || busy} onClick={() => void save()}>{busy ? <i className="spin" /> : t("keys.save")}</button>
        <button type="button" className="btn sm ghost" onClick={onCancel}>{t("common.cancel")}</button>
      </div>
      {msg ? <p className={`small ${msg.ok ? "keys-ok" : "keys-bad"}`}>{msg.text}</p> : <p className="muted small">{t("keys.helpLine", { help: v.help, name: v.name })}</p>}
    </div>
  );
}

function Row({ v, editing, onEdit, reload }: { v: KeyVendor; editing: boolean; onEdit: (on: boolean) => void; reload: () => void }) {
  const [menu, setMenu] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hint = savedHint(v);
  const unreadable = Boolean(v.saved && "unreadable" in v.saved);
  const check = async () => {
    setMenu(false);
    setNote(t("keys.checking"));
    const r = await keysApi.check(v.id).catch((e: unknown) => ({ ok: false as const, message: errText(e) }));
    setNote(r.ok ? t("keys.checkOk") : r.message);
  };
  const remove = async () => {
    setMenu(false);
    setConfirmDelete(false);
    try { await keysApi.remove(v.id); reload(); } catch (e) { setNote(errText(e)); }
  };
  return (
    <li className="keys-row">
      <span className="keys-badge" aria-hidden="true">{BADGE[v.id] ?? v.name.slice(0, 1)}</span>
      <span className="keys-name">
        <b>{v.name}{!v.verified && <em className="keys-tag" title={t("keys.betaTip")}>{t("keys.betaTag")}</em>}</b>
        <small>{v.caps.map((c) => CAP_NAME[c]).join(" · ")}{hint ? ` · …${hint.hint}${hint.region ? ` · ${hint.region === "cn" ? t("keys.regionCn") : t("keys.regionIntl")}` : ""}` : ""}</small>
        {note && <small className="keys-note">{note}</small>}
      </span>
      {unreadable ? (
        // the key may well be there: say the Keychain did not answer, never 「填 Key」
        <span className="keys-actions">
          <span className="small keys-note">{t("keys.keychainSilent")}</span>
          <button type="button" className="btn sm ghost" onClick={reload}>{t("keys.retry")}</button>
        </span>
      ) : hint ? (
        <span className="keys-actions">
          <span className="keys-ok small">{t("keys.ok")}</span>
          <span className="keys-more">
            <button type="button" className="btn sm ghost icon" aria-label={t("keys.moreAria", { name: v.name })} aria-expanded={menu} onClick={() => setMenu(!menu)}>⋯</button>
            {menu && (
              <span className="keys-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => void check()}>{t("keys.check")}</button>
                <button type="button" role="menuitem" onClick={() => { setMenu(false); onEdit(true); }}>{t("keys.replace")}</button>
                <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(false); setConfirmDelete(true); }}>{t("keys.remove")}</button>
              </span>
            )}
          </span>
        </span>
      ) : !editing && <button type="button" className="btn sm" onClick={() => onEdit(true)}>{t("keys.add")}</button>}
      {confirmDelete && (
        <span className="keys-confirm">
          <span className="small">{t("keys.confirmRemove", { name: v.name })}</span>
          <button type="button" className="btn sm danger" onClick={() => void remove()}>{t("keys.remove")}</button>
          <button type="button" className="btn sm ghost" onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</button>
        </span>
      )}
      {editing && <KeyForm v={v} onSaved={() => { onEdit(false); reload(); }} onCancel={() => onEdit(false)} />}
    </li>
  );
}

/** The list itself; `compact` (first-run guide) shows the three most needed and folds the rest. */
export function MyKeys({ compact = false, onChange }: { compact?: boolean; onChange?: (state: KeysState) => void }) {
  const [st, setSt] = useState<KeysState | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [more, setMore] = useState(!compact);
  const [error, setError] = useState<string | null>(null);
  const load = () => keysApi.list().then((s) => { setSt(s); onChange?.(s); }).catch((e: unknown) => setError(errText(e)));
  useEffect(() => { void load(); }, []);
  if (error) return <p className="keys-bad small">{error}</p>;
  if (!st) return <div className="skeleton-row" />;
  const shown = more ? st.vendors : st.vendors.filter((v) => FIRST.includes(v.id) || v.saved);
  const rest = st.vendors.filter((v) => !shown.includes(v));
  return (
    <>
      <ul className="keys-list">
        {shown.map((v) => <Row key={v.id} v={v} editing={editing === v.id} onEdit={(on) => setEditing(on ? v.id : null)} reload={() => void load()} />)}
      </ul>
      {rest.length > 0 && <button type="button" className="keys-fold" onClick={() => setMore(true)}>{t("keys.foldMore", { names: fmt.list(rest.map((v) => v.name)) })}</button>}
    </>
  );
}

/** Spending limits in US$ (the app keeps them in its own unit; docs/keys.md). Folded: most people never touch them. */
function Limits() {
  const [lim, setLim] = useState<{ maxPerCall: number; maxPerDay: number; spentToday: number } | null>(null);
  useEffect(() => { void api.platform().then((s) => setLim(s.limits)).catch(() => {}); }, []);
  if (!lim) return null;
  const usd = (n: number) => Math.round(unitsToUsd(n) * 100) / 100;
  const save = (patch: { maxPerCall?: number; maxPerDay?: number }) => void api.savePlatform(patch).then(() => api.platform()).then((s) => setLim(s.limits)).catch(() => {});
  return (
    <details className="set-adv keys-limits">
      <summary>{t("keys.limits")}</summary>
      <label className="set-field"><span>{t("keys.limitCall")}</span>
        <input id="keys-limit-call" className="field num" type="number" min={0} step={0.5} defaultValue={usd(lim.maxPerCall)} key={`c${lim.maxPerCall}`} onBlur={(e) => save({ maxPerCall: usdToUnits(Number(e.target.value) || 0) })} /></label>
      <label className="set-field"><span>{t("keys.limitDay")}</span>
        <input id="keys-limit-day" className="field num" type="number" min={0} step={1} defaultValue={usd(lim.maxPerDay)} key={`d${lim.maxPerDay}`} onBlur={(e) => save({ maxPerDay: usdToUnits(Number(e.target.value) || 0) })} /></label>
      <p className="muted small">{t("keys.limitNote", { spent: `$${usd(lim.spentToday).toFixed(2)}` })}</p>
    </details>
  );
}

/** 「设置 › 我的 Key」 as a settings section. */
export function OwnKeysSection() {
  return (
    <section className="set-section">
      <h3>{t("keys.title")}</h3>
      <p className="muted small">{t("keys.intro")}</p>
      <MyKeys />
      <Limits />
    </section>
  );
}
