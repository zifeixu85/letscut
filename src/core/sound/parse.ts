import type { OnlineSound, SoundLicense, SoundStats } from "./online.ts";

/** Reading the public search pages of Freesound and Mixkit. Everything read here is third-party text: data only. */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

const decode = (s: string): string => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, e: string) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
  const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

const plainText = (s: string): string => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

const attr = (block: string, name: string): string => decode(new RegExp(`data-${name}="([^"]*)"`).exec(block)?.[1] ?? "");

const whole = (s: string): number => Number.parseInt(s, 10) || 0;

const MAX_TITLE = 120;
const MAX_AUTHOR = 60;

/** Only licences that allow commercial use are kept. */
const FREESOUND_LICENSE: Record<string, SoundLicense> = { "Creative Commons 0": "cc0", Attribution: "cc-by" };

const FREESOUND_PREVIEW = /^https:\/\/cdn\.freesound\.org\/previews\/[\w/.-]+-lq\.mp3$/;

function freesoundStats(block: string): SoundStats {
  const rating = /aria-label="Average rating of ([\d.]+)"/.exec(block)?.[1];
  const votes = /bw-rating__count[^>]*>\((\d+)\)/.exec(block)?.[1];
  return {
    downloads: whole(attr(block, "num-downloads")),
    comments: whole(attr(block, "num-comments")),
    ...(rating && votes ? { rating: Number(rating), votes: whole(votes) } : {}),
  };
}

export function parseFreesound(html: string): OnlineSound[] {
  const rows: OnlineSound[] = [];
  for (const block of html.split('class="bw-search__result"').slice(1)) {
    const id = attr(block, "sound-id");
    const lq = attr(block, "mp3");
    // the licence's own title attribute, not data-title: an uploader chooses that one
    const license = FREESOUND_LICENSE[/(?<![\w-])title="License: ([^"]+)"/.exec(block)?.[1] ?? ""];
    if (!/^\d+$/.test(id) || !license || !FREESOUND_PREVIEW.test(lq)) continue;
    const hq = lq.replace(/-lq\.mp3$/, "-hq.mp3");
    const author = attr(block, "username").slice(0, MAX_AUTHOR);
    const path = new RegExp(`href="(/people/[^"/]+/sounds/${id}/)"`).exec(block)?.[1];
    const note = plainText(/<div class="max-h-60px[^"]*"\s*>([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "").slice(0, 90);
    rows.push({
      key: `freesound:${id}`, source: "freesound", title: attr(block, "title").slice(0, MAX_TITLE) || `Freesound ${id}`, ...(author ? { author } : {}),
      seconds: Number(attr(block, "duration")) || undefined, license, page: `https://freesound.org${path ?? `/s/${id}/`}`,
      preview: hq, file: hq, stats: freesoundStats(block), ...(note ? { note } : {}), score: 0,
    });
  }
  return rows;
}

const clockSeconds = (s: string): number | undefined => {
  const parts = s.split(":").map(Number);
  return parts.length === 2 && parts.every(Number.isFinite) ? parts[0]! * 60 + parts[1]! : undefined;
};

export function parseMixkit(html: string, page: string): OnlineSound[] {
  const rows: OnlineSound[] = [];
  for (const block of html.split('data-audio-player-item-id-value="').slice(1)) {
    const id = block.slice(0, block.indexOf('"'));
    if (!/^\d+$/.test(id)) continue;
    const title = plainText(/item-grid-card__title">([\s\S]*?)<\/h2>/.exec(block)?.[1] ?? "").slice(0, MAX_TITLE);
    const clock = /data-test-id="duration">\s*([\d:]+)/.exec(block)?.[1];
    const base = `https://assets.mixkit.co/active_storage/sfx/${id}/${id}`;
    rows.push({ key: `mixkit:${id}`, source: "mixkit", title: title || `Mixkit ${id}`, seconds: clock ? clockSeconds(clock) : undefined, license: "mixkit", page, preview: `${base}-preview.mp3`, file: `${base}.wav`, score: 0 });
  }
  return rows;
}
