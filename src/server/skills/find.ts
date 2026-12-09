import { z } from "zod";
import type { SkillLink } from "../../core/skills/cards.ts";
import { cleanLine } from "../../core/skills/manifest.ts";
import { matchRecommended } from "../../core/skills/recommended.ts";
import { AppError } from "../base/app-error.ts";

/**
 * find_skills: the recommended list first (reviewed, pinned), then GitHub's repository search (no sign-in: 10
 * searches a minute). Not skills.sh or ClawHub: searching those means running their npx CLI, i.e. downloaded code.
 * Every hit is only a link; nothing is fetched until the user opens it on the card.
 */

const SEARCH = "https://api.github.com/search/repositories";
const PER_PAGE = 8;

const repoSchema = z.object({
  html_url: z.string().url(),
  full_name: z.string(),
  description: z.string().nullable().optional(),
  stargazers_count: z.number().optional(),
  pushed_at: z.string().nullable().optional(),
  archived: z.boolean().optional(),
  license: z.object({ spdx_id: z.string().nullable().optional() }).nullable().optional(),
});
const resultSchema = z.object({ items: z.array(z.unknown()) });

/**
 * A GitHub search for Skill repositories about `words` (English). Name and description only, best match first:
 * matching READMEs or sorting by stars brings up huge unrelated repositories (seen 11-02: awesome-go for 人名条).
 */
export async function searchGitHub(words: string): Promise<SkillLink[]> {
  const clean = words.replace(/[^\p{L}\p{N}\s.-]/gu, " ").replace(/\s+/g, " ").trim();
  const q = `${clean}${/\bskills?\b/i.test(clean) ? "" : " skill"} in:name,description`;
  const r = await fetch(`${SEARCH}?q=${encodeURIComponent(q)}&per_page=${PER_PAGE}`, {
    headers: { "user-agent": "AI-Jianjitai-skills", accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 403 || r.status === 429) throw new AppError("skills.server.searchLimited", { status: 429 });
  if (!r.ok) throw new AppError("skills.server.searchFailed", { status: r.status }, { status: 502 });
  const items = resultSchema.parse(await r.json()).items;
  const out: SkillLink[] = [];
  for (const raw of items) {
    const p = repoSchema.safeParse(raw);
    if (!p.success || p.data.archived || !p.data.html_url.startsWith("https://github.com/")) continue;
    const lic = p.data.license?.spdx_id;
    out.push({
      url: p.data.html_url, title: cleanLine(p.data.full_name, 80), what: cleanLine(p.data.description ?? "", 160), reviewed: false,
      ...(lic && lic !== "NOASSERTION" ? { license: lic } : {}), ...(p.data.stargazers_count !== undefined ? { stars: p.data.stargazers_count } : {}),
      ...(p.data.pushed_at ? { updated: p.data.pushed_at.slice(0, 10) } : {}),
    });
  }
  return out;
}

/** Recommended matches, then GitHub (skipped without English words, or when GitHub fails: said in `note`). */
export async function findSkills(query: string, english?: string): Promise<{ items: SkillLink[]; note?: string }> {
  const ours: SkillLink[] = matchRecommended(`${query} ${english ?? ""}`).map((r) => ({ url: r.url, title: r.name, what: r.what, reviewed: true, use: r.use, license: r.license }));
  const words = english?.trim() || query;
  // GitHub's search does not understand Chinese well: without English words it only finds noise
  if (!/[A-Za-z]{3,}/.test(words)) return { items: ours, note: "GitHub 上要用英文关键词搜，这次只列了剪辑台推荐的" };
  try {
    const theirs = await searchGitHub(words);
    const seen = new Set(ours.map((o) => o.url.split("/tree/")[0]));
    return { items: [...ours, ...theirs.filter((t) => !seen.has(t.url))] };
  } catch (e) {
    return { items: ours, note: e instanceof Error ? e.message : String(e) };
  }
}
