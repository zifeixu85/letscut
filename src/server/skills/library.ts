import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { nanoid } from "nanoid";
import { cleanLine, LIMITS, parseSkillMd, safeRelPath, skillId, type Frontmatter, type SkillEntry, type SkillReview, type SkillSource } from "../../core/skills/manifest.ts";
import { REVIEW_VERSION, reviewSkill, type SkillFile } from "../../core/skills/review.ts";
import { DATA_ROOT } from "../config.ts";
import { fetchGitHubFolder, parseGitHubUrl } from "./github.ts";
import { writeAtomic } from "../base/json-file.ts";
import { AppError } from "../base/app-error.ts";
import { localAbsolutePath } from "../base/os.ts";

/**
 * The app's own Skill library: `<data>/skills/<id>/` holds the files exactly as fetched, `skills/index.json` what
 * the user decided about each (on/off, scripts allowed) and the hash taken at install. Only the user's actions in
 * settings write here — the AI reads through list_skills / read_skill.
 */

export const SKILLS_DIR = join(DATA_ROOT, "skills");
const INDEX = join(SKILLS_DIR, "index.json");
const STAGING = join(SKILLS_DIR, ".staging");
const SKIP = /^(\.git|node_modules|\.DS_Store)$/;

/** A Skill found in a source, reviewed but not installed yet (the settings card shows these). */
export interface Candidate { dir: string; name: string; description: string; review: SkillReview }
export interface Staged { stagingId: string; source: SkillSource; candidates: Candidate[] }

/** One change to the index at a time (install, switch, delete, the tamper check): each re-reads inside the lock. */
let queue: Promise<unknown> = Promise.resolve();
function locked<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

async function readIndex(): Promise<SkillEntry[]> {
  if (!existsSync(INDEX)) return [];
  try {
    return JSON.parse(await readFile(INDEX, "utf8")) as SkillEntry[];
  } catch {
    // never answer [] here: the next write would wipe the library
    throw new AppError("skills.server.indexBroken", { file: INDEX }, { status: 500 });
  }
}

async function writeIndex(list: SkillEntry[]): Promise<void> {
  await mkdir(SKILLS_DIR, { recursive: true });
  await writeAtomic(INDEX, JSON.stringify(list, null, 2));
}

interface Listed { rel: string; size: number; ctime: number }

/** Every file under `dir` (relative paths), refusing links, `..` and anything past the install limits. */
export async function listFiles(dir: string): Promise<Listed[]> {
  const out: Listed[] = [];
  let bytes = 0;
  const walk = async (d: string) => {
    for (const name of await readdir(d)) {
      if (SKIP.test(name)) continue;
      const full = join(d, name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) throw new AppError("skills.server.noSymlink", { path: relative(dir, full) });
      if (st.isDirectory()) { await walk(full); continue; }
      if (!st.isFile()) continue;
      const rel = safeRelPath(relative(dir, full).split("\\").join("/"));
      if (!rel) throw new AppError("skills.server.unsafePath", { path: name });
      bytes += st.size;
      out.push({ rel, size: st.size, ctime: st.ctimeMs });
      if (out.length > LIMITS.files) throw new AppError("skills.server.folderTooMany", { max: LIMITS.files });
      if (bytes > LIMITS.bytes) throw new AppError("skills.server.folderTooBig", { mb: LIMITS.bytes / 1048576 });
    }
  };
  await walk(dir);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

/** Files with their text (binary and oversized files have none) for the review. */
export async function loadFiles(dir: string): Promise<SkillFile[]> {
  const files: SkillFile[] = [];
  for (const f of await listFiles(dir)) {
    if (f.size > LIMITS.fileBytes) { files.push({ path: f.rel, size: f.size }); continue; }
    const buf = await readFile(join(dir, f.rel));
    files.push({ path: f.rel, size: f.size, ...(buf.includes(0) ? {} : { text: buf.toString("utf8") }) });
  }
  return files;
}

/** sha256 over the relative paths and contents, in path order. */
export async function hashDir(dir: string): Promise<string> {
  const h = createHash("sha256");
  for (const f of await listFiles(dir)) h.update(`${f.rel}\0`).update(await readFile(join(dir, f.rel))).update("\0");
  return h.digest("hex");
}

/**
 * The hash of an installed Skill, recomputed only when a file was added, removed or written since the last check
 * (paths, sizes and change times — a change time cannot be set back by hand). Runs on every chat turn.
 */
const hashed = new Map<string, { sig: string; hash: string }>();
async function currentHash(dir: string): Promise<string> {
  if (!existsSync(dir)) return "";
  const sig = (await listFiles(dir)).map((f) => `${f.rel}:${f.size}:${f.ctime}`).join("|");
  const known = hashed.get(dir);
  if (known?.sig === sig) return known.hash;
  const hash = await hashDir(dir);
  hashed.set(dir, { sig, hash });
  return hash;
}

/** Skill folders inside a fetched source: every folder holding a SKILL.md. */
function skillDirs(files: SkillFile[]): string[] {
  return files.filter((f) => /(^|\/)SKILL\.md$/.test(f.path)).map((f) => f.path.replace(/\/?SKILL\.md$/, "")).sort();
}

function within(files: SkillFile[], dir: string): SkillFile[] {
  if (!dir) return files;
  return files.filter((f) => f.path.startsWith(`${dir}/`)).map((f) => ({ ...f, path: f.path.slice(dir.length + 1) }));
}

const LICENCE = /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i;

/**
 * The licence file a Skill folder inherits from a folder above it (a repository with a root LICENSE and
 * skills/<name>/), as a path in the fetched source; none when the folder has its own.
 */
function inheritedLicence(all: SkillFile[], dir: string): SkillFile | undefined {
  if (!dir || within(all, dir).some((f) => LICENCE.test(f.path))) return undefined;
  const parts = dir.split("/");
  for (let i = parts.length - 1; i >= 0; i--) {
    const base = parts.slice(0, i).join("/");
    const lic = all.find((f) => f.path.split("/").length === i + 1 && (!base || f.path.startsWith(`${base}/`)) && LICENCE.test(f.path.split("/").pop()!));
    if (lic) return lic;
  }
  return undefined;
}

/** What the review sees for one Skill: its own files, plus the inherited licence as LICENSE. */
function skillFiles(all: SkillFile[], dir: string): SkillFile[] {
  const lic = inheritedLicence(all, dir);
  return [...within(all, dir), ...(lic ? [{ ...lic, path: "LICENSE" }] : [])];
}

/** A Skill's display name and description, from untrusted SKILL.md text: one line each, capped. */
function names(data: Frontmatter, dir: string): { name: string; description: string } {
  return { name: cleanLine(data.name, 80) || cleanLine(dir.split("/").pop(), 80) || "skill", description: cleanLine(data.description, 300) };
}

/** Left over from a run that stopped mid-way (staging is only kept while a review card is open, at most an hour). */
export async function sweepStaging(olderThanMs = 60 * 60_000): Promise<void> {
  if (!existsSync(STAGING)) return;
  for (const name of await readdir(STAGING)) {
    const p = join(STAGING, name);
    const st = await lstat(p).catch(() => null);
    if (st && Date.now() - st.mtimeMs > olderThanMs) await rm(p, { recursive: true, force: true });
  }
}

/** Fetch a source (GitHub folder URL or an absolute local folder) into staging and review every Skill in it. */
export async function inspectSource(input: string): Promise<Staged> {
  const stagingId = `stg_${nanoid(8)}`;
  const dir = join(STAGING, stagingId);
  await mkdir(dir, { recursive: true });
  try {
    let source: SkillSource;
    const gh = parseGitHubUrl(input);
    if (gh) {
      const r = await fetchGitHubFolder(gh, dir);
      source = { kind: "github", url: r.url, commit: r.commit };
    } else if (localAbsolutePath(input) && existsSync(input)) {
      const root = await realpath(input);
      await listFiles(root); // limits and links before copying anything
      await cp(root, dir, { recursive: true, filter: (src) => !relative(root, src).split(sep).some((part) => SKIP.test(part)) });
      source = { kind: "folder", url: input };
    } else {
      throw new AppError("skills.server.whereFrom");
    }
    const files = await loadFiles(dir);
    const dirs = skillDirs(files);
    if (!dirs.length) throw new AppError("skills.server.noSkillMd");
    const candidates = dirs.map((d) => {
      const own = skillFiles(files, d);
      const { data } = parseSkillMd(own.find((f) => f.path === "SKILL.md")?.text ?? "");
      return { dir: d, ...names(data, d), review: reviewSkill(own, data) };
    });
    return { stagingId, source, candidates };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Install the chosen Skills of a staged source, off unless the user enabled them on the review card. Each is copied
 * into a fresh folder and renamed into place, so a half-copied or reused folder never becomes an installed Skill.
 */
export function installStaged(staged: Pick<Staged, "stagingId" | "source">, dirs: string[], enable: boolean): Promise<SkillEntry[]> {
  return locked(async () => {
    const stage = join(STAGING, staged.stagingId);
    if (!/^stg_[\w-]+$/.test(staged.stagingId) || !existsSync(stage)) throw new AppError("skills.server.checkExpiredAdd", { status: 410 });
    const placed: string[] = [];
    try {
      const files = await loadFiles(stage);
      const list = await readIndex();
      const added: SkillEntry[] = [];
      for (const d of dirs) {
        if (!skillDirs(files).includes(d)) throw d ? new AppError("skills.server.noSkillIn", { dir: d }) : new AppError("skills.server.noSkillAtRoot");
        const own = skillFiles(files, d);
        const { data } = parseSkillMd(own.find((f) => f.path === "SKILL.md")?.text ?? "");
        const { name, description } = names(data, d);
        // folders on disk count as taken too (a leftover must never be merged into)
        const onDisk = existsSync(SKILLS_DIR) ? await readdir(SKILLS_DIR) : [];
        const id = skillId(name, [...list.map((s) => s.id), ...onDisk]);
        const target = join(SKILLS_DIR, id);
        const tmp = join(SKILLS_DIR, `.install-${nanoid(6)}`);
        try {
          for (const f of within(files, d)) {
            await mkdir(dirname(join(tmp, f.path)), { recursive: true });
            await cp(join(stage, d ? `${d}/${f.path}` : f.path), join(tmp, f.path));
          }
          const lic = inheritedLicence(files, d);
          if (lic) await cp(join(stage, lic.path), join(tmp, "LICENSE"));
          await rename(tmp, target);
        } finally {
          await rm(tmp, { recursive: true, force: true });
        }
        placed.push(target);
        const entry: SkillEntry = {
          id,
          name,
          description,
          source: staged.source.kind === "github" ? { ...staged.source, url: d ? staged.source.url.replace(/\/?$/, `/${d}`) : staged.source.url } : { ...staged.source, url: d ? join(staged.source.url, d) : staged.source.url },
          installedAt: new Date().toISOString(),
          enabled: enable,
          mode: "named",
          scripts: false,
          hash: await currentHash(target),
          review: reviewSkill(own, data),
        };
        list.push(entry);
        added.push(entry);
      }
      await writeIndex(list);
      return added;
    } catch (e) {
      // nothing of a failed install stays behind
      for (const p of placed) await rm(p, { recursive: true, force: true });
      throw e;
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  });
}

export async function discardStaged(stagingId: string): Promise<void> {
  if (/^stg_[\w-]+$/.test(stagingId)) await rm(join(STAGING, stagingId), { recursive: true, force: true });
}

/**
 * Every installed Skill, checked against its install hash: a changed one is switched off and flagged. A review made
 * by older review rules is redone from the (unchanged) files.
 */
export function listSkills(): Promise<SkillEntry[]> {
  return locked(async () => {
    const list = await readIndex();
    let changed = false;
    for (const s of list) {
      const dir = join(SKILLS_DIR, s.id);
      const now = await currentHash(dir).catch(() => "");
      if (now !== s.hash && !s.tampered) { s.tampered = true; s.enabled = false; changed = true; }
      if (!s.tampered && s.review.version !== REVIEW_VERSION) {
        const files = await loadFiles(dir);
        s.review = reviewSkill(files, parseSkillMd(files.find((f) => f.path === "SKILL.md")?.text ?? "").data);
        changed = true;
      }
    }
    if (changed) await writeIndex(list);
    return list;
  });
}

export async function updateSkill(id: string, patch: Partial<Pick<SkillEntry, "enabled" | "scripts" | "mode">>): Promise<SkillEntry> {
  await listSkills(); // the tamper check first
  return locked(async () => {
    const list = await readIndex();
    const s = list.find((x) => x.id === id);
    if (!s) throw new AppError("skills.server.noSkill", { status: 404 });
    if (patch.enabled && s.tampered) throw new AppError("skills.server.tampered", { status: 409 });
    Object.assign(s, patch);
    await writeIndex(list);
    return s;
  });
}

export function removeSkill(id: string): Promise<void> {
  return locked(async () => {
    const list = await readIndex();
    if (!list.some((s) => s.id === id)) throw new AppError("skills.server.noSkill", { status: 404 });
    await rm(join(SKILLS_DIR, id), { recursive: true, force: true });
    hashed.delete(join(SKILLS_DIR, id));
    await writeIndex(list.filter((s) => s.id !== id));
  });
}

/** SKILL.md as installed, on or off, for the settings page's 「查看原文」. */
export async function skillText(id: string): Promise<string> {
  const entry = (await listSkills()).find((s) => s.id === id);
  if (!entry) throw new Error("没有这个 Skill");
  return readFile(join(SKILLS_DIR, entry.id, "SKILL.md"), "utf8");
}

/** An enabled, untouched Skill and one of its files (SKILL.md by default), for read_skill. */
export async function readSkill(id: string, file = "SKILL.md"): Promise<{ entry: SkillEntry; dir: string; text: string; files: string[] }> {
  const entry = (await listSkills()).find((s) => s.id === id);
  if (!entry) throw new Error(`没有这个 Skill：${id}（用 list_skills 看已启用的）`);
  if (!entry.enabled) throw new Error(entry.tampered ? `Skill「${entry.name}」的文件被改过，已停用` : `Skill「${entry.name}」还没启用：请用户在 设置 › Skills 与插件 里打开`);
  const rel = safeRelPath(file);
  if (!rel) throw new Error("文件路径不对");
  const dir = join(SKILLS_DIR, id);
  const files = (await listFiles(dir)).map((f) => f.rel);
  if (!files.includes(rel)) throw new Error(`这个 Skill 里没有 ${rel}`);
  return { entry, dir, text: await readFile(join(dir, rel), "utf8"), files };
}
