import { z } from "zod";
import { AppError } from "./app-error.ts";
import { localAbsolutePath } from "./os.ts";

/**
 * The one check for a path a request or an AI tool names (an import, a reference video, a folder to read), made before
 * anything touches the disk. On Windows it must be a local absolute path: a share on another computer (`\\host\share`,
 * `//host/share`) would be connected to with the user's Windows sign-in (NTLM), and a relative one depends on the
 * server's own folder. macOS takes any path, as before. tests/arch-request-paths.test.ts keeps new entries on it.
 */
export const onThisComputer = (path: string, platform: NodeJS.Platform = process.platform): boolean => platform !== "win32" || localAbsolutePath(path, platform);

/** Refuse (400, its own words) a path that is not on this computer; the path itself when it is. */
export function assertOnThisComputer(path: string): string {
  if (!onThisComputer(path)) throw new AppError("errors.notOnThisComputer", { status: 400 });
  return path;
}

/**
 * A schema field for such a path: the field's own rules first (`requestPath(z.string().min(2))`), then the check. A
 * refusal is thrown as it is (AppError), so the page and the AI get its words rather than 「the request was wrong」.
 */
export const requestPath = <S extends z.ZodType<string>>(field: S) => field.transform(assertOnThisComputer);
