/**
 * The shape another language's table must have: every key of the Chinese table, strings as strings and functions with
 * the same parameters. `export const home = { … } satisfies Shape<typeof zh.home>` — a missing or extra key, or a
 * function taking other parameters, does not compile.
 */
export type Shape<T> = { [K in keyof T]: T[K] extends (p: infer P) => string ? (p: P) => string : string };
