import { createContext, useContext, useEffect, useState } from "react";
import { t } from "../../core/i18n/index.ts";
import type { Recording } from "./api.ts";
import { CloneForm, type CloneFormProps } from "./CloneForm.tsx";
import { CompareVoices } from "./CompareVoices.tsx";
import { DefaultVoices } from "./DefaultVoices.tsx";
import { forgetVoices, useVoiceLibrary } from "./library.ts";
import { ProviderCards } from "./ProviderCards.tsx";
import { RecordingsPanel } from "./Recordings.tsx";
import { tip } from "./ui.tsx";
import { VoiceLibrary } from "./VoiceLibrary.tsx";
import "./voices.css";

export type VoiceHubTab = "overview" | "library" | "recordings" | "clone" | "compare";

export interface VoiceHubProps {
  /** language → `speak()` id of its default voice; `zh-CN` is the Chinese default (settings.voiceDefault) */
  defaults?: Record<string, string>;
  /** save a default (undefined: none for that language); without it the hub shows no defaults */
  onDefault?: (lang: string, id: string | undefined) => void | Promise<void>;
  /** 我的声音's service (settings.voiceProvider) and where a change is saved */
  ownService?: string;
  onOwnService?: (id: string) => void | Promise<void>;
  /** open 设置 › 云端生成 (the platform's connection and spending limits) */
  onSetup?: (where: "cloud") => void;
  initialTab?: VoiceHubTab;
}

/** What a workbench adds to the hub while it opens 设置 › 配音 from inside itself. */
export interface VoiceHubExtras {
  /** languages 对比试听 offers (多语言台: the batch's) */
  compareLangs?: readonly string[];
  /** the language a voice cloned from a file will mostly speak */
  cloneLang?: string;
  /** more places to take a recording to clone from (多语言台: a cut of an imported video) */
  samplers?: CloneFormProps["samplers"];
}
export const VoiceHubExtras = createContext<VoiceHubExtras>({});

/**
 * 配音中心: the default voices, the three services, every voice, 我的录音, cloning and
 * listening side by side, in one place for the whole app — 设置 › 配音 shows it, workbenches only pick from it.
 */
export function VoiceHub({ defaults = {}, onDefault, ownService, onOwnService, onSetup, initialTab = "overview" }: VoiceHubProps) {
  const { compareLangs, cloneLang, samplers } = useContext(VoiceHubExtras);
  const lib = useVoiceLibrary();
  // services may have changed since the page loaded (the platform connected, a voice cloned in the toolkit)
  useEffect(() => { forgetVoices(); }, []);
  const [tab, setTab] = useState<VoiceHubTab>(initialTab);
  const [use, setUse] = useState<Recording | null>(null);
  const tabs: Array<{ id: VoiceHubTab; name: string; tip?: string }> = [
    { id: "overview", name: onDefault ? t("voices.tabDefaultsServices") : t("voices.services") },
    { id: "library", name: t("voices.tabLibrary"), tip: t("voices.tabLibraryTip") },
    { id: "recordings", name: t("voices.myRecordings"), tip: t("voices.tabRecordingsTip") },
    { id: "clone", name: t("voices.cloneVoice"), tip: t("voices.tabCloneTip") },
    { id: "compare", name: t("voices.tabCompare"), tip: t("voices.tabCompareTip") },
  ];
  return (
    <div className="vh">
      <div className="tabs" role="tablist">
        {tabs.map((x) => <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? "on" : ""} onClick={() => setTab(x.id)} {...(x.tip ? tip(x.name, x.tip) : {})}>{x.name}</button>)}
      </div>
      {tab === "overview" ? (
        <div className="vh-overview">
          {onDefault && (
            <>
              <h4 className="vh-head">{t("voices.defaultVoices")}</h4>
              <DefaultVoices defaults={defaults} onDefault={onDefault} />
              <h4 className="vh-head">{t("voices.services")}</h4>
            </>
          )}
          <ProviderCards providers={lib.providers} onSetup={onSetup} ownService={ownService} onOwnService={onOwnService} />
        </div>
      ) : tab === "library" ? <VoiceLibrary defaults={defaults} onDefault={onDefault} />
        : tab === "recordings" ? <RecordingsPanel onUse={(r) => { setUse(r); setTab("clone"); }} />
        : tab === "clone" ? <CloneForm key={use?.id ?? ""} providers={lib.providers ?? []} initial={use} onRecord={() => setTab("recordings")} defaultLang={cloneLang} samplers={samplers} />
        : <CompareVoices langs={compareLangs} useHint={onDefault ? undefined : t("voices.compareHintMarkets")} />}
    </div>
  );
}
