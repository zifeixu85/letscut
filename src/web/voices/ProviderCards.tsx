import { useEffect, useState } from "react";
import { t, tOr } from "../../core/i18n/index.ts";
import { vapi, type ProviderCard, type VoiceSetup } from "./api.ts";
import { forgetVoices } from "./library.ts";
import { Spinner, tip, Vi } from "./ui.tsx";
import { costSource } from "../keys/cost.ts";
import { providerText } from "../lib/catalog.ts";

export interface ProviderCardsProps {
  providers: ProviderCard[] | null;
  /** open 设置 › 云端生成, where the platform is connected and its spending limits are set */
  onSetup?: (where: "cloud") => void;
  /** 我的声音's service (MiniMax / CosyVoice, settings.voiceProvider) and where a change is saved */
  ownService?: string;
  onOwnService?: (id: string) => void | Promise<void>;
}

/** The three services: which can be used, what they cost, and what is missing where one cannot. */
export function ProviderCards({ providers, onSetup, ownService, onOwnService }: ProviderCardsProps) {
  const [checking, setChecking] = useState(false);
  const recheck = () => { setChecking(true); forgetVoices(true); window.setTimeout(() => setChecking(false), 800); };
  if (!providers) return <div className="vh-services"><Spinner /> {t("voices.providersLoading")}</div>;
  return (
    <div className="vh-services">
      <p className="vh-dim"><Vi.shield size={13} /> {t(costSource() === "keys" ? "voices.providersKeys" : "voices.providersPlatform")}</p>
      {providers.map(providerText).map((p) => (
        <section key={p.id} className={`vh-provider ${p.configured ? "ready" : ""}`}>
          <header>
            <div><b>{p.name}</b><small>{p.vendor}{p.local ? ` · ${t("voices.localFree")}` : ""}</small></div>
            <span className={`chip ${p.configured ? "ok" : ""}`}>{t(p.configured ? "voices.providerReady" : "voices.providerNotReady")}</span>
          </header>
          <p className="vh-dim">{p.cloning ? t("voices.providerBlurb", { blurb: p.blurb, cloning: p.cloning }) : p.blurb}</p>
          {p.id === "app" && p.configured && onOwnService && <OwnService value={ownService} onChange={onOwnService} />}
          {!p.configured && (
            <div className="row">
              {p.detail && <span className="vh-hint warn">{p.detail}</span>}
              {p.id === "platform" && onSetup && <button className="btn sm" onClick={() => onSetup("cloud")} {...tip(t("voices.goCloudSettingsTip"), t("voices.goCloudSettingsDesc"))}>{t("voices.goCloudSettings")}</button>}
              {p.id !== "macos" && <button className="btn sm ghost" disabled={checking} onClick={recheck} {...tip(t("voices.recheck"), t(p.id === "app" ? "voices.recheckApp" : "voices.recheckPlatform"))}>{checking ? <Spinner /> : <Vi.refresh size={13} />}{t("voices.recheck")}</button>}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/** Which service reads 我的声音 (the toolkit's profile lists them with their price per minute). */
function OwnService({ value, onChange }: { value?: string; onChange: (id: string) => void | Promise<void> }) {
  const [setup, setSetup] = useState<VoiceSetup | null>(null);
  useEffect(() => { vapi.setup().then(setSetup).catch(() => setSetup(null)); }, []);
  const options = setup?.voices.find((v) => v.kind === "clone")?.providers ?? [];
  if (options.length < 2) return null;
  const current = value && options.some((o) => o.id === value) ? value : setup?.provider ?? options[0]!.id;
  return (
    <div className="row">
      <span className="vh-dim">{t("voices.ownServiceLead")}</span>
      <div className="seg sm" role="radiogroup" aria-label={t("voices.ownServiceAria")}>
        {options.map((o) => (
          <button key={o.id} role="radio" aria-checked={current === o.id} className={current === o.id ? "on" : ""} onClick={() => void onChange(o.id)}
            {...tip(tOr(`voices.toolkit.${o.id}`, o.label), t("voices.ownServiceTip", { model: o.model ?? o.id, perMinute: o.perMinute ?? 0 }))}>{tOr(`voices.toolkit.${o.id}`, o.label)}<small>{t("voices.ownServicePrice", { perMinute: o.perMinute ?? 0 })}</small></button>
        ))}
      </div>
    </div>
  );
}
