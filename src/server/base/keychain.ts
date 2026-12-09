import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BUNDLED, DATA_ROOT } from "../config.ts";
import { run, type RunResult } from "../process.ts";
import { withFileLock, writeAtomic } from "./json-file.ts";
import { powershell } from "./os.ts";

/**
 * Where the platform key and the user's own service keys are kept (generate/client.ts, keys/store.ts).
 *
 * macOS: the login Keychain through /usr/bin/security, exactly as before.
 *
 * Windows: there is no `security`. A file per service in <data folder>/secrets holds each value encrypted with DPAPI for
 * the current Windows user, so only that user on that computer can read it back. It answers the three calls the key
 * stores make, with the same exit codes (0 found, 44 not found), so they need no second code path.
 *
 * Both answer null when the store could not be asked this time (timed out, could not start), never 「no key」.
 */
export function keychain(args: string[], input?: string): Promise<RunResult | null> {
  // spelled out (not process.ts SECURITY_BIN): tests that stub run() alone still see the call they expect
  if (process.platform !== "win32") return run("/usr/bin/security", args, { check: false, input, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return windowsKeychain(dpapi, join(DATA_ROOT, "secrets"))(args, input);
}

/** Encrypting and decrypting one value for the current user; null when Windows did not do it. */
export interface Protector { protect(text: string): Promise<string | null>; unprotect(sealed: string): Promise<string | null> }

/** DPAPI through PowerShell; the value goes on stdin, never on a command line other processes can read. */
const dpapi: Protector = {
  async protect(text) {
    const r = await powershell("Add-Type -AssemblyName System.Security; $t = [Console]::In.ReadToEnd(); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($t), $null, 'CurrentUser'))", { input: text, signal: AbortSignal.timeout(10_000) });
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  },
  async unprotect(sealed) {
    const r = await powershell("Add-Type -AssemblyName System.Security; $b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))", { input: sealed, signal: AbortSignal.timeout(10_000) });
    return r.code === 0 ? r.stdout.replace(/\r?\n$/, "") : null;
  },
};

const found = (value: string): RunResult => ({ stdout: `${value}\n`, stderr: "", code: 0 });
const notFound: RunResult = { stdout: "", stderr: "The specified item could not be found in the keychain.", code: 44 };
const done: RunResult = { stdout: "", stderr: "", code: 0 };

/** the value after a flag: `-s <service>`, `-a <account>` */
const flag = (args: string[], name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

/** the one line the key stores give `security -i`: add-generic-password -U -s "<service>" -a "<account>" -l "<label>" -w <value> */
const ADD = /^add-generic-password -U -s "([^"]*)" -a "([^"]*)" -l "[^"]*" -w (\S+)\s*$/;

/** The Windows store (exported for the tests, which give it a stand-in protector and a temp folder). */
export function windowsKeychain(protector: Protector, dir: string) {
  const fileOf = (service: string) => join(dir, `${encodeURIComponent(service)}.json`);
  // a file that is not there is an empty store; one that cannot be read throws, so it is never taken for empty and
  // written over (that would drop the other services' keys): the caller answers 「did not answer」 instead
  const read = async (service: string): Promise<Record<string, string>> => {
    const file = fileOf(service);
    if (!existsSync(file)) return {};
    const all: unknown = JSON.parse(await readFile(file, "utf8"));
    if (!all || typeof all !== "object" || Array.isArray(all) || Object.values(all).some((v) => typeof v !== "string")) throw new Error(`not a key store: ${file}`);
    return all as Record<string, string>;
  };
  // read, change, write under the file's lock (two saves at once both stay)
  const change = (service: string, edit: (all: Record<string, string>) => Record<string, string> | null) => withFileLock(fileOf(service), async () => {
    const next = edit(await read(service));
    if (!next) return false;
    await mkdir(dir, { recursive: true });
    await writeAtomic(fileOf(service), JSON.stringify(next));
    return true;
  });
  return async (args: string[], input?: string): Promise<RunResult | null> => {
    // the tests' switch (process.ts): an empty store, nothing written
    if (process.env.AICUT_KEYCHAIN === "none" && !BUNDLED) return notFound;
    try {
      const [command] = args;
      if (command === "find-generic-password") {
        const sealed = (await read(flag(args, "-s") ?? ""))[flag(args, "-a") ?? ""];
        if (!sealed) return notFound;
        const value = await protector.unprotect(sealed);
        return value === null ? null : found(value);
      }
      if (command === "delete-generic-password") {
        const account = flag(args, "-a") ?? "";
        const removed = await change(flag(args, "-s") ?? "", (all) => {
          if (!(account in all)) return null;
          const { [account]: _gone, ...rest } = all;
          return rest;
        });
        return removed ? done : notFound;
      }
      const m = command === "-i" ? ADD.exec(input ?? "") : null;
      if (m) {
        const sealed = await protector.protect(m[3]!);
        if (!sealed) return null;
        await change(m[1]!, (all) => ({ ...all, [m[2]!]: sealed }));
        return done;
      }
      return { stdout: "", stderr: `not supported here: ${command ?? ""}`, code: 1 };
    } catch {
      // the folder could not be read or written: not asked this time, which is not 「no key」
      return null;
    }
  };
}
