import { useCallback, useEffect, useState } from "react";
import type { StorageReport } from "../../server/storage.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { bytes, errText } from "../lib/format.ts";
import "./storage.css";
import { taskWords } from "../ui/tasks.ts";

type Target = "prores" | "tools";
interface Row { name: string; size: number; hint: string; target?: Target; blocked?: boolean }

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, {
    method,
    headers: { "x-aicut-client": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok || data.error) throw new Error(data.error ?? t("common.requestFailed", { status: r.status }));
  return data;
}

function rowsOf(r: StorageReport): Row[] {
  return [
    { name: t("storage.prores"), size: r.prores.free, target: "prores", blocked: Boolean(r.prores.blocked), hint: taskWords(r.prores.blocked, r.prores.blockedMsg) ?? (r.prores.inUse ? t("storage.proresFreeInUse", { size: bytes(r.prores.inUse) }) : t("storage.proresFree")) },
    { name: t("storage.tools"), size: r.tools, target: "tools", hint: t("storage.toolsHint") },
    { name: t("storage.exports"), size: r.exports, hint: t("storage.exportsHint") },
    { name: t("storage.cache"), size: r.cache, hint: t("storage.cacheHint") },
  ];
}

/** 设置 › 清理空间: what the app's folder holds; cleaning asks once more, because the files leave their projects. */
export function StorageSection() {
  const [report, setReport] = useState<StorageReport | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [armed, setArmed] = useState<Target | null>(null);
  const [cleaning, setCleaning] = useState<Target | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      setReport(await req<StorageReport>("GET", "/api/storage"));
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const clean = async (target: Target) => {
    setArmed(null);
    setCleaning(target);
    setError("");
    setDone("");
    try {
      const r = await req<{ freedBytes: number }>("POST", "/api/storage/clean", { target });
      setDone(t("storage.done", { size: bytes(r.freedBytes) }));
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setCleaning(null);
    }
  };

  return (
    <section className="set-section">
      <div className="set-head">
        <h3>{t("storage.title")}</h3>
        <button className="btn sm ghost" onClick={() => { setReport(null); setDone(""); void load(); }} disabled={!report || Boolean(cleaning)}>{t("storage.recalc")}</button>
      </div>
      <p className="muted small">{report ? t("storage.summaryWith", { size: bytes(report.total) }) : t("storage.summary")}</p>
      {!report && !error && <p className="muted small" role="status">{t("storage.calculating")}</p>}
      {report && (
        <ul className="st-rows">
          {rowsOf(report).map((row) => (
            <li key={row.name}>
              <div className="st-text">
                <b>{row.name}</b>
                <span className={`small ${row.blocked ? "st-blocked" : "muted"}`}>{row.hint}</span>
              </div>
              <span className="st-size">{bytes(row.size)}</span>
              <div className="st-action">
                {row.target && armed === row.target ? (
                  <>
                    <button className="btn sm ghost" onClick={() => setArmed(null)}>{t("common.cancel")}</button>
                    <button className="btn sm primary" onClick={() => void clean(row.target!)}>{t("storage.toTrash")}</button>
                  </>
                ) : row.target ? (
                  <button className="btn sm" disabled={!row.size || row.blocked || Boolean(cleaning)} onClick={() => setArmed(row.target!)}>
                    {cleaning === row.target ? t("storage.cleaning") : <><I.trash size={14} />{t("storage.clean")}</>}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {done && <p className="small st-done" role="status">{done}</p>}
      {error && <p className="small st-blocked" role="alert">{error}</p>}
    </section>
  );
}
