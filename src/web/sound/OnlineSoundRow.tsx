import { useEffect, useState } from "react";
import { ONLINE_SOURCES, SOURCE_NAMES, type OnlineSource } from "../../core/sound/online.ts";
import { errText } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { onlineApi, type OnlineStatus } from "./onlineApi.ts";
import "./online.css";
import { t, tOr } from "../../core/i18n/index.ts";

/** The plugin's row in 设置 › Skills 与插件: off by default, and switching it on goes through its notice. */
export function OnlineSoundRow() {
  const toast = useEditor((s) => s.toast);
  const [st, setSt] = useState<OnlineStatus | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => { onlineApi.status().then(setSt).catch(() => setSt(null)); }, []);

  const apply = async (change: Promise<OnlineStatus>) => {
    try { const next = await change; setSt((now) => (now ? { ...now, ...next } : now)); }
    catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const flip = () => { if (st?.enabled) void apply(onlineApi.setEnabled(false)); else setAsking(true); };
  const agree = () => { setAsking(false); void apply(onlineApi.setEnabled(true)); };

  return (
    <li className={`sk-row plugin ${st?.enabled ? "on" : ""}`}>
      <span className={`dot ${st?.enabled ? "ok" : "warn"}`} aria-hidden="true" />
      <span className="sk-row-text">
        <span className="sk-row-name"><b>{t("skills.online.name")}</b><span className="sk-badges"><span className="sk-badge yellow" title={t("skills.online.thirdPartyTip")}>{t("skills.online.thirdParty")}</span><span className="sk-badge" title={t("skills.online.networkTip")}>{t("skills.online.network")}</span></span></span>
        <small className="sk-desc muted">{st ? tOr("skills.online.notice", st.notice) : t("skills.online.checking")}</small>
        {asking && (
          <span className="online-ask">
            <button className="btn sm" onClick={agree}>{t("skills.online.agree")}</button>
            <button className="btn sm ghost" onClick={() => setAsking(false)}>{t("common.cancel")}</button>
          </span>
        )}
        {st?.enabled && (
          <span className="online-sources">
            {ONLINE_SOURCES.map((s: OnlineSource) => (
              <label key={s} title={s === "pixabay" ? t("skills.online.pixabayTip") : t("skills.online.sourceTip", { name: SOURCE_NAMES[s] })}>
                <input type="checkbox" checked={st.sources[s]} onChange={(e) => void apply(onlineApi.setSource(s, e.target.checked))} />{SOURCE_NAMES[s]}
              </label>
            ))}
          </span>
        )}
      </span>
      <input type="checkbox" className="switch" checked={Boolean(st?.enabled)} disabled={!st} onChange={flip} aria-label={st?.enabled ? t("skills.online.turnOff") : t("skills.online.turnOn")} title={st?.enabled ? t("skills.online.onTip") : t("skills.online.offTip")} />
    </li>
  );
}
