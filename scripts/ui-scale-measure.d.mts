export const KINDS: readonly string[];
/** counts per kind and value inside `scope` (or the whole page); null when the scope is not on the page */
export function measure(scope: string | null): { out: Record<string, Record<string, number>>; where: Record<string, string[]> } | null;
