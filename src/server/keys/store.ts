import { chmod, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { PRODUCT } from "../../core/product.ts";
import { keychain } from "../base/keychain.ts";
import type { Region, VendorId, VendorKey } from "./types.ts";
import { writeAtomic } from "../base/json-file.ts";
import { AppError } from "../base/app-error.ts";

/**
 * The user's own service keys (docs/keys.md). They live in the login Keychain, one item per service
 * (PRODUCT.storage.keychainOwnKeys, account = the service), and only this server reads them: never the editor page, never the
 * AI's processes (runtimes.ts passes the AI an environment without them), never a log. There is no plain-file fallback:
 * a Keychain that refuses the key means the key is not saved, and the user is told.
 *
 * Tests and the clean-room check set AICUT_KEYS_FILE to keep keys in a 0600 file of their own instead, so they never
 * touch a real Keychain.
 */

const SERVICE = PRODUCT.storage.keychainOwnKeys;
/** What a key may contain: the services' keys are letters, digits and `._-+/=:` (JWT-style keys have dots). */
export const KEY_CHARS = /^[A-Za-z0-9._\-+/=:]{8,400}$/;
const Stored = z.object({ key: z.string().regex(KEY_CHARS, "Key 里有不认识的字符：请重新复制"), region: z.enum(["cn", "intl"]).optional() });
/** In the Keychain an item holds `<region>|<key>` (region may be empty). */
const pack = (v: VendorKey) => `${v.region ?? ""}|${v.key}`;
function unpack(text: string): VendorKey | null {
  const at = text.indexOf("|");
  const r = Stored.safeParse(at < 0 ? { key: text } : { key: text.slice(at + 1), ...(text.slice(0, at) ? { region: text.slice(0, at) } : {}) });
  return r.success ? r.data : null;
}
const FileStore = z.record(z.string(), Stored);

const fileStore = (): string | undefined => process.env.AICUT_KEYS_FILE || undefined;

async function readFileStore(path: string): Promise<Record<string, VendorKey>> {
  try { return FileStore.parse(JSON.parse(await readFile(path, "utf8"))); } catch { return {}; }
}

async function writeFileStore(path: string, all: Record<string, VendorKey>): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeAtomic(path, JSON.stringify(all), 0o600);
  await chmod(path, 0o600);
}

// a `security` that could not run (timed out, killed) is null here and reads as 「did not answer」 below, never as no key.
// On Windows the same calls go to a DPAPI-encrypted file instead (base/keychain.ts)
const security = (args: string[], input?: string) => keychain(args, input);

/** Only definite answers are kept; a Keychain that did not answer is asked again next time. */
const cache = new Map<VendorId, VendorKey | null>();

/**
 * What reading a service's key gave, as for the platform key (src/server/generate/client.ts KeyRead): the key;
 * a definite 「no key」 (the Keychain answered: item not found, exit 44, or an item that is not a key); or a Keychain that
 * did not answer this time (locked, busy, timed out). A key that is there but could not be read is not 「no key」
 *.
 */
export type VendorKeyRead = { key: VendorKey } | { missing: true } | { unreadable: true };

/** Said when the Keychain did not answer: the key may well be there, ask again. */
export const KEYCHAIN_UNREADABLE = "钥匙串这次没回应，稍后再试";

export async function readVendorKeyStatus(id: VendorId): Promise<VendorKeyRead> {
  const file = fileStore();
  if (file) { const k = (await readFileStore(file))[id]; return k ? { key: k } : { missing: true }; }
  if (cache.has(id)) { const k = cache.get(id)!; return k ? { key: k } : { missing: true }; }
  const r = await security(["find-generic-password", "-s", SERVICE, "-a", id, "-w"]);
  const answered = r?.code === 0 || r?.code === 44;
  const value = r?.code === 0 && r.stdout.trim() ? unpack(r.stdout.trim()) : null;
  if (answered) cache.set(id, value);
  if (value) return { key: value };
  return answered ? { missing: true } : { unreadable: true };
}

/** The key, or null (none, or the Keychain did not answer: readVendorKeyStatus tells which). */
export async function readVendorKey(id: VendorId): Promise<VendorKey | null> {
  const r = await readVendorKeyStatus(id);
  return "key" in r ? r.key : null;
}

/** Save the key for a service, or with null remove it. */
export async function saveVendorKey(id: VendorId, value: VendorKey | null): Promise<void> {
  const file = fileStore();
  if (file) {
    const all = await readFileStore(file);
    const next = { ...all };
    if (value) next[id] = Stored.parse(value); else delete next[id];
    await writeFileStore(file, next);
    return;
  }
  cache.delete(id);
  await security(["delete-generic-password", "-s", SERVICE, "-a", id]);
  if (!value) { cache.set(id, null); return; }
  // given to `security` on stdin, never on a command line other processes can read; KEY_CHARS has no space or quote
  await security(["-i"], `add-generic-password -U -s "${SERVICE}" -a "${id}" -l "${PRODUCT.name} 我的 Key（${id}）" -w ${pack(Stored.parse(value))}\n`);
  const check = await readVendorKeyFresh(id);
  if (check?.key !== value.key) throw new AppError("errors.keysNotStored", { status: 503 });
  cache.set(id, check);
}

async function readVendorKeyFresh(id: VendorId): Promise<VendorKey | null> {
  cache.delete(id);
  return readVendorKey(id);
}

/** The services that have a key, with the region and the last four characters (for 「我的 Key」; never the key). */
export async function keyHints(ids: readonly VendorId[]): Promise<Partial<Record<VendorId, { region?: Region; hint: string } | { unreadable: true }>>> {
  const out: Partial<Record<VendorId, { region?: Region; hint: string } | { unreadable: true }>> = {};
  for (const id of ids) {
    const r = await readVendorKeyStatus(id);
    if ("key" in r) out[id] = { ...(r.key.region ? { region: r.key.region } : {}), hint: r.key.key.slice(-4) };
    else if ("unreadable" in r) out[id] = { unreadable: true };
  }
  return out;
}

export const forgetKeys = (): void => cache.clear();
