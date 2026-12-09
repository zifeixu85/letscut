export const CJK: RegExp;
export function files(dir: string): string[];
export function scan(src: string): { lits: Array<{ at: number; text: string }>; blank: string };
export function cjkCount(src: string): number;
