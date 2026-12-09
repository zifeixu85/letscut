import { useEffect, useState } from "react";
import { genApi, type VoiceQuoteView } from "./api.ts";
import { canPay } from "./window.ts";
import { t } from "../../core/i18n/index.ts";
import { approxCost } from "../keys/cost.ts";
import { yuanText } from "./voice-money.ts";

/**
 * The price of a line before it is read, for a 「配音」 button (配音确认卡): asked again a moment after the
 * words or the voice change. In the app window the click is the confirmation; outside it a paid line only makes a
 * card, so the button says where to confirm instead (canClick false).
 */

export interface LinePrice {
  /** 「约 ¥0.05」「约 0.6 积分」, 「不收费」 for a line read before; null while asking, or for a free voice */
  label: string | null;
  /** costs money (and was not read before) */
  paid: boolean;
  /** a click here reads it now: the window, a free voice or a line read before */
  canClick: boolean;
  loading: boolean;
}

const ASK_AFTER_MS = 400;

export function useLinePrice(projectId: string, line: { text: string; voice?: string; start?: number; rate?: number; replaceClipId?: string }): LinePrice {
  const [quote, setQuote] = useState<VoiceQuoteView | null>(null);
  const [loading, setLoading] = useState(false);
  const text = line.text.trim();
  useEffect(() => {
    if (!text) { setQuote(null); return; }
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      genApi.voiceQuote(projectId, { text, ...(line.voice ? { voice: line.voice } : {}), ...(line.start !== undefined ? { start: line.start } : {}), ...(line.rate !== undefined ? { rate: line.rate } : {}), ...(line.replaceClipId ? { replaceClipId: line.replaceClipId } : {}) })
        // no price: the button stays as it was (the server still decides when it is clicked)
        .then((q) => { if (live) setQuote(q); }, (e: unknown) => { if (live) { setQuote(null); console.warn("voiceover price not asked", e); } })
        .finally(() => { if (live) setLoading(false); });
    }, ASK_AFTER_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [projectId, text, line.voice, line.start, line.rate, line.replaceClipId]);
  const paid = Boolean(quote?.paid && !quote.cached);
  // 我的声音 in 元, a platform voice in the app's unit: about so much either way
  const label = !quote || !quote.paid ? null : quote.cached ? t("generate.price.free")
    : quote.yuan !== undefined ? t("generate.price.about", { price: yuanText(quote.credits) }) : approxCost(quote.credits);
  return { label, paid, canClick: !paid || canPay(quote ? { windowOnly: quote.windowOnly } : null), loading };
}
