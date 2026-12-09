/**
 * How hard the in-app agent thinks. Video production defaults to high: the editor's chat must reach the
 * quality of an outside conversation with a high-reasoning model. One setting for both runtimes, mapped to each
 * CLI's own flag (Codex `model_reasoning_effort`, which calls the top level "xhigh"; Claude Code `--effort`).
 */

export const REASONING_EFFORTS = ["low", "medium", "high", "max"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const DEFAULT_EFFORT: ReasoningEffort = "high";

export const EFFORT_NAMES: Record<ReasoningEffort, string> = { low: "低", medium: "中", high: "高", max: "最高" };

export const effortOf = (v: unknown): ReasoningEffort => (REASONING_EFFORTS as readonly string[]).includes(v as string) ? (v as ReasoningEffort) : DEFAULT_EFFORT;

/** Codex CLI config override. */
export const codexEffortArgs = (e: ReasoningEffort): string[] => ["-c", `model_reasoning_effort="${e === "max" ? "xhigh" : e}"`];

/** Claude Code CLI flag (low | medium | high | xhigh | max). */
export const claudeEffortArgs = (e: ReasoningEffort): string[] => ["--effort", e];
