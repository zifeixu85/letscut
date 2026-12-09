import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LIMITS, safeRelPath } from "../../core/skills/manifest.ts";
import { AppError } from "../base/app-error.ts";

/**
 * Fetch one folder of a GitHub repository at a pinned commit, file by file (never the whole repository), into a
 * staging folder. Nothing fetched is run: the files are only read by the review.
 */

/** `ref` and `path` as they appear after /tree/ or /blob/: a branch name may itself contain slashes, resolved later. */
export interface GitHubRef { owner: string; repo: string; ref?: string; path: string }

/** github.com/o/r, …/tree/<ref>/<path>, …/blob/<ref>/<path>/SKILL.md */
export function parseGitHubUrl(url: string): GitHubRef | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
  const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts.length < 2) return null;
  const [owner, repo, mode, ref, ...rest] = parts as [string, string, string?, string?, ...string[]];
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  if (!mode) return { owner, repo: repo.replace(/\.git$/, ""), path: "" };
  if ((mode !== "tree" && mode !== "blob") || !ref) return null;
  let path = rest.join("/");
  if (mode === "blob") path = path.split("/").slice(0, -1).join("/");
  return { owner, repo, ref, path };
}

const UA = "AI-Jianjitai-skills";
/** the whole fetch of one source, every request included */
const DEADLINE_MS = 3 * 60_000;

async function get(url: string, signal: AbortSignal, json = true): Promise<Response> {
  const r = await fetch(url, { headers: { "user-agent": UA, ...(json ? { accept: "application/vnd.github+json" } : {}) }, signal });
  if (r.status === 403 || r.status === 429) throw new AppError("skills.server.githubLimited", { status: 429 });
  return r;
}

/**
 * The commit of `ref` and the folder inside the repository. "/tree/feature/x/skills/a" is ambiguous: try the branch as
 * "feature", then "feature/x", … (up to four segments) until GitHub knows it.
 */
async function resolveRef(api: string, ref: GitHubRef, signal: AbortSignal): Promise<{ commit: string; path: string }> {
  if (!ref.ref) {
    const r = await get(`${api}/commits/HEAD`, signal);
    if (!r.ok) throw new AppError("skills.server.noRepo", { status: r.status }, { status: 404 });
    return { commit: ((await r.json()) as { sha: string }).sha, path: ref.path };
  }
  const rest = ref.path ? ref.path.split("/") : [];
  for (let k = 0; k <= Math.min(3, rest.length); k++) {
    const name = [ref.ref, ...rest.slice(0, k)].join("/");
    const r = await get(`${api}/commits/${encodeURIComponent(name)}`, signal);
    if (r.ok) return { commit: ((await r.json()) as { sha: string }).sha, path: rest.slice(k).join("/") };
    if (r.status !== 404 && r.status !== 422) throw new AppError("skills.server.githubStatus", { status: r.status }, { status: 502 });
  }
  throw new AppError("skills.server.noRef", { ref: ref.ref }, { status: 404 });
}

/** Download the folder (and the repository's licence when the folder has none) at one commit into `dest`. */
export async function fetchGitHubFolder(ref: GitHubRef, dest: string): Promise<{ commit: string; url: string }> {
  const signal = AbortSignal.timeout(DEADLINE_MS);
  const { owner, repo } = ref;
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const { commit, path } = await resolveRef(api, ref, signal);
  const tr = await get(`${api}/git/trees/${commit}?recursive=1`, signal);
  if (!tr.ok) throw new AppError("skills.server.noTree", { status: tr.status }, { status: 502 });
  const tree = (await tr.json()) as { tree: Array<{ path: string; type: string; size?: number; mode?: string }>; truncated?: boolean };
  // a truncated list would review only part of the Skill
  if (tree.truncated) throw new AppError("skills.server.repoTooBig");
  const prefix = path ? `${path.replace(/\/+$/, "")}/` : "";
  const blobs = tree.tree.filter((e) => e.type === "blob" && e.path.startsWith(prefix));
  if (!blobs.length) throw new AppError("skills.server.noFilesHere");
  // symlinks (mode 120000) and submodules are not part of a Skill
  const files = blobs.filter((e) => e.mode !== "120000");
  if (files.length > LIMITS.files) throw new AppError("skills.server.tooManyFiles", { n: files.length });
  const bytes = files.reduce((s, e) => s + (e.size ?? 0), 0);
  if (bytes > LIMITS.bytes) throw new AppError("skills.server.tooBig", { mb: Math.round(bytes / 1048576) });
  const big = files.find((e) => (e.size ?? 0) > LIMITS.fileBytes);
  if (big) throw new AppError("skills.server.fileTooBig", { mb: LIMITS.fileBytes / 1048576, path: big.path });
  const raw = (p: string) => `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${p.split("/").map(encodeURIComponent).join("/")}`;
  for (const e of files) {
    const rel = safeRelPath(e.path.slice(prefix.length));
    if (!rel) throw new AppError("skills.server.unsafePath", { path: e.path });
    const r = await get(raw(e.path), signal, false);
    if (!r.ok) throw new AppError("skills.server.downloadFailed", { status: r.status, path: e.path }, { status: 502 });
    const out = join(dest, rel);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, Buffer.from(await r.arrayBuffer()));
  }
  // a Skill folder inside a bigger repository is usually licensed by the repository's root licence
  if (prefix && !files.some((e) => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(e.path.slice(prefix.length)))) {
    const root = tree.tree.find((e) => e.type === "blob" && /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(e.path));
    if (root && (root.size ?? 0) <= LIMITS.fileBytes) {
      const r = await get(raw(root.path), signal, false);
      if (r.ok) await writeFile(join(dest, "LICENSE"), Buffer.from(await r.arrayBuffer()));
    }
  }
  return { commit, url: `https://github.com/${owner}/${repo}/tree/${commit}${path ? `/${path}` : ""}` };
}
