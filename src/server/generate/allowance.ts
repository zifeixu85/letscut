/**
 * 「本次对话再花 X 积分以内不用再问我」: only the user grants it, on a card. It lives in memory —
 * closing the app ends it — for this project's current conversation, at most 2 hours, and never past the daily
 * limit. Cards it covers are still shown, marked as approved by the allowance.
 */

export const ALLOWANCE_HOURS = 2;

interface Allowance { credits: number; spent: number; until: number; chatId?: string }
const allowances = new Map<string, Allowance>();

export interface AllowanceState { credits: number; spent: number; left: number; until: string }

export function grantAllowance(projectId: string, credits: number, chatId?: string): void {
  allowances.set(projectId, { credits, spent: 0, until: Date.now() + ALLOWANCE_HOURS * 3600_000, chatId });
}

export function stopAllowance(projectId: string): void {
  allowances.delete(projectId);
}

/**
 * What is left for this conversation (null: none, expired, or another conversation). A project's first conversation
 * has no id yet, so "no id" is a conversation of its own: starting a new one (which gets an id) ends the allowance.
 */
export function allowanceState(projectId: string, chatId?: string): AllowanceState | null {
  const a = allowances.get(projectId);
  if (!a) return null;
  if (Date.now() > a.until || (a.chatId ?? "") !== (chatId ?? "")) {
    allowances.delete(projectId);
    return null;
  }
  return { credits: a.credits, spent: a.spent, left: Math.max(0, Math.round((a.credits - a.spent) * 100) / 100), until: new Date(a.until).toISOString() };
}

/** Take `credits` from the allowance if all of it is left (checked and taken in one step); false otherwise. */
export function takeAllowance(projectId: string, chatId: string | undefined, credits: number): boolean {
  const left = allowanceState(projectId, chatId)?.left ?? 0;
  const a = allowances.get(projectId);
  if (!a || credits > left + 1e-9) return false;
  a.spent = Math.round((a.spent + credits) * 100) / 100;
  return true;
}
