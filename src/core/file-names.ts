/**
 * A path's parts, whichever system wrote it, for pages and shared code that cannot use node:path. A Windows path
 * (`C:\…`, `\\server\…`) splits on both slashes; any other only on "/", so a macOS file name that contains a backslash
 * stays whole and every macOS path splits exactly as `path.split("/")` did.
 */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

export const pathParts = (path: string): string[] => path.split(WINDOWS_PATH.test(path) ? /[\\/]/ : "/");

/** the last part (the file or folder name); "" for a path that ends with a slash, as `split("/").pop()` gave */
export const fileBaseName = (path: string): string => pathParts(path).pop() ?? "";
