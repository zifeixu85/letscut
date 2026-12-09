import { t } from "../../core/i18n/index.ts";
import type { MentionItem } from "../../core/skills/mention.ts";
import { RECOMMENDED_SKILLS } from "../../core/skills/recommended.ts";
import { assetsApi } from "../canvas/assetsApi.ts";
import { skillsApi } from "./api.ts";

/**
 * What the chat's @ list offers: this project's own assets (本片资产, from the canvas's asset library), the enabled
 * Skills (a recommended one under its purpose, e.g. 数字揭晓) and the installed plugins. Skills are read at most every
 * 10 s; installing or switching a Skill drops the copy (refreshMentions). Assets are read each time the list opens.
 */

let cache: { at: number; items: MentionItem[] } | null = null;

/** 本片资产：名字就是 @ 后面的字，AI 用 canvas_get 认出它（资产读不到时只是没有这一组） */
async function projectAssets(projectId: string | undefined): Promise<MentionItem[]> {
  if (!projectId) return [];
  const view = await assetsApi.list(projectId).catch(() => null);
  return (view?.own ?? []).map((a) => ({ token: a.name.replace(/\s+/g, ""), label: a.name, hint: t("skills.assetHint", { kind: a.kind, look: a.look ?? "" }), kind: "asset" as const }));
}

export async function loadMentionItems(projectId?: string): Promise<MentionItem[]> {
  const assets = await projectAssets(projectId);
  return [...assets, ...(await skillItems())];
}

async function skillItems(): Promise<MentionItem[]> {
  if (cache && Date.now() - cache.at < 10_000) return cache.items;
  const r = await skillsApi.list();
  const purpose = new Map(RECOMMENDED_SKILLS.map((x) => [x.id, x.name]));
  const items: MentionItem[] = [
    ...r.skills.filter((s) => s.enabled).map((s) => ({ token: s.id, label: purpose.get(s.id) ?? s.name, hint: s.description, kind: "skill" as const })),
    ...(r.blender.installed ? [{ token: "Blender", label: "Blender", hint: t("skills.blenderHint", { version: r.blender.version ?? "" }), kind: "plugin" as const }] : []),
  ];
  cache = { at: Date.now(), items };
  return items;
}

/** A Skill was installed, switched or removed: the next @ reads the list again. */
export function refreshMentions(): void { cache = null; }
