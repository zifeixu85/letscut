/** 平台's rate: 1 元 = 10 积分. */
export const CREDITS_PER_YUAN = 10;

const SERVICE_NAMES: Readonly<Record<string, string>> = { video: "视频", image: "图片", music: "音乐", talking: "数字人", voice: "配音" };

/** A ledger line's name: the service and its model. An entry from before the ledger said what was made has only the model. */
export function spendName(line: { what: string; model: string }): string {
  const service = SERVICE_NAMES[line.what];
  return service ? `${service} ${line.model}` : line.model;
}

/** What a video cost: two figures, never added together or turned into 元. */
export interface Cost {
  /** API 费用, in US$: what was really paid to network services with the user's own keys. Local agents' tokens are never turned into money */
  apiUsd: number;
  /** 积分: what the platform charged, plus what was billed in 元 at 1 元 = 10 积分 */
  credits: number;
  /** the part of `credits` billed in 元 directly (a voice service), which does not come off the platform balance */
  yuan: number;
}

/** The API 费用 of a summary: what the user's own keys paid network services; 0 when nothing was. */
export const paidUsd = (u: { ownKeys?: { usd: number } }): number => u.ownKeys?.usd ?? 0;

/** The part of a total the service never confirmed: a request that timed out may or may not have been charged. */
export interface Unsure {
  count: number;
  credits: number;
  yuan: number;
}

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
const total = <K extends string>(lines: ReadonlyArray<Record<K, number>>, key: K) => lines.reduce((sum, l) => sum + l[key], 0);

/** The one sum behind the inspector, the AI's answer and a batch's total. */
export function costOf(spend: ReadonlyArray<{ credits: number; yuan: number }>, apiUsd = 0): Cost {
  const credits = total(spend, "credits");
  const yuan = total(spend, "yuan");
  return { apiUsd: round(apiUsd, 4), credits: round(credits + yuan * CREDITS_PER_YUAN, 2), yuan: round(yuan, 4) };
}

/** How much of these lines' cost is unsure, each in the unit it was charged in; null when every charge is confirmed. */
export function unsureOf(spend: ReadonlyArray<{ unsure?: Unsure }>): Unsure | null {
  const lines = spend.flatMap((l) => (l.unsure ? [l.unsure] : []));
  if (!lines.length) return null;
  return { count: total(lines, "count"), credits: round(total(lines, "credits"), 2), yuan: round(total(lines, "yuan"), 4) };
}
