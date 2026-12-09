import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { ProgressLine } from "../components/ProgressLine.tsx";
import { api, type Capabilities, type ChatMessage } from "../lib/api.ts";
import { errText } from "../lib/format.ts";
import { downloadStage, offerRows, sizeText } from "../lib/model-offer.ts";
import { useEditor } from "../lib/store.ts";

interface Props { m: ChatMessage; live: boolean; answer?: string; onSend: (text: string) => void }

/**
 * The AI asks before a model is downloaded (offer_model_download). Only the click here starts it: the route is for the
 * window alone, so the AI cannot press it. The download is in Settings' list too, and goes on when this chat is closed.
 */
export function ModelDownloadCard({ m, live, answer, onSend }: Props) {
  const offer = m.download!;
  const toast = useEditor((s) => s.toast);
  const [pack, setPack] = useState<Capabilities["packs"][number] | null>(null);
  const load = useCallback(() => api.capabilities().then((c) => setPack(c.packs.find((p) => p.id === offer.packId) ?? null)).catch((e: unknown) => toast({ tone: "error", text: errText(e) })), [offer.packId, toast]);
  useEffect(() => { void load(); }, [load]);
  const stage = downloadStage(pack, answer);
  useEffect(() => {
    if (stage !== "running") return;
    const t = setInterval(() => void load(), 1000);
    return () => clearInterval(t);
  }, [stage, load]);

  // the user chose to download, so the AI goes on by itself once the model is here
  const carryOn = t("editor.chat.model.carryOn", { name: offer.name });
  const watching = useRef(false);
  useEffect(() => {
    if (stage === "running") watching.current = true;
    if (stage !== "done" || !watching.current) return;
    watching.current = false;
    if (live) onSend(carryOn);
  }, [stage, live, onSend, carryOn]);

  const act = (f: () => Promise<unknown>) => void f().then(load, (e: unknown) => toast({ tone: "error", text: errText(e) }));
  const d = pack?.download;
  const pct = d?.total ? Math.min(100, Math.round((d.received / d.total) * 100)) : 0;
  const deciding = live && (stage === "ask" || stage === "failed");

  return (
    <div className={`plan-card model-offer ${deciding ? "live" : ""}`}>
      <h4>{stage === "done" ? t("editor.chat.model.done") : t("editor.chat.model.ask")}</h4>
      <dl className="plan-items">
        {offerRows(offer).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {stage === "running" && d && (
        <div className="pack-progress" role="status">
          <ProgressLine value={d.status === "verifying" ? 1 : pct / 100} label={offer.name} />
          <small className="muted">{d.status === "verifying" ? t("editor.chat.model.verifying") : `${sizeText(d.received)} / ${sizeText(d.total)}`}</small>
          <button className="btn sm ghost" onClick={() => act(() => api.packCancel(offer.packId))}>{t("editor.chat.cancel")}</button>
        </div>
      )}
      {stage === "failed" && <small className="pack-error">{d?.message}</small>}
      {deciding && (
        <div className="flow-actions">
          <button className="btn sm ghost" onClick={() => onSend(t("editor.chat.model.decline"))}>{t("editor.chat.model.decline")}</button>
          <button className="btn sm primary" onClick={() => act(() => api.packDownload(offer.packId))}><I.download size={13} />{stage === "failed" ? t("editor.chat.model.retryDownload") : t("editor.chat.model.download")}</button>
        </div>
      )}
      {stage === "done" && live && <div className="flow-actions"><button className="btn sm primary" onClick={() => onSend(carryOn)}><I.check size={13} />{t("editor.chat.continue")}</button></div>}
      {stage === "declined" && answer && <div className="flow-answer" data-user-content title={answer}><span className="flow-answer-text">{answer}</span></div>}
    </div>
  );
}
