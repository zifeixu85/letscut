import type { VendorAdapter, VendorId } from "../types.ts";
import { dashscope } from "./dashscope.ts";
import { elevenlabs } from "./elevenlabs.ts";
import { evolink } from "./evolink.ts";
import { heygen } from "./heygen.ts";
import { minimax } from "./minimax.ts";
import { wavespeed } from "./wavespeed.ts";

/**
 * The six services a user can bring a key for (docs/keys.md). The order is the order 「我的 Key」 lists them and the
 * order the router takes a kind's default from: a service in China before one abroad for the same kind (MiniMax
 * before ElevenLabs for 配音, 百炼 before HeyGen and WaveSpeed for 照片说话), as the platform's own defaults are.
 */
export const VENDORS: Record<VendorId, VendorAdapter> = { evolink, minimax, elevenlabs, dashscope, heygen, wavespeed };

/** model key -> the service that offers it (keys are the platform's, unique across services and regions) */
const OWNERS = new Map<string, VendorId>(
  Object.values(VENDORS).flatMap((a) => [...a.catalog("cn"), ...a.catalog("intl")].map((e) => [e.key, a.id] as const)),
);

/** Which service owns a catalog model key; undefined for a key none of them offers. */
export const vendorOf = (modelKey: string): VendorId | undefined => OWNERS.get(modelKey);
