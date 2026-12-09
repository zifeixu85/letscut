import type { Size } from "../../safe-area.ts";
import { motionTheme, withBrand } from "../themes.ts";
import { analogyTemplate } from "./analogy.ts";
import { annotateTemplate } from "./annotate.ts";
import { compareTemplate } from "./compare.ts";
import { dataTemplate } from "./data.ts";
import { flowTemplate } from "./flow.ts";
import { formulaTemplate } from "./formula.ts";
import { globeTemplate } from "./globe.ts";
import { hookTemplate } from "./hook.ts";
import { makeCtx, type BuiltShot, type MotionTemplate } from "./kit.ts";
import { physicsTemplate } from "./physics.ts";
import { principleTemplate } from "./principle.ts";
import { timelineTemplate } from "./timeline.ts";

/** 知识讲解的画面模板（参数化，按节拍出现）。AI 先选模板填参数；没有合适的才自己写页面。 */
export const MOTION_TEMPLATES: MotionTemplate<never>[] = [
  hookTemplate,
  principleTemplate,
  physicsTemplate,
  formulaTemplate,
  flowTemplate,
  compareTemplate,
  timelineTemplate,
  dataTemplate,
  analogyTemplate,
  annotateTemplate,
  globeTemplate,
] as unknown as MotionTemplate<never>[];

export const motionTemplate = (id: string): MotionTemplate<never> | undefined => MOTION_TEMPLATES.find((t) => t.id === id);

/** 按模板 + 参数做出页面（参数不对时报出哪一项不对） */
export function buildTemplateShot(id: string, params: unknown, o: { size: Size; seconds: number; fps?: number; theme?: string; brandColors?: string[] }): BuiltShot {
  const t = motionTemplate(id);
  if (!t) throw new Error(`没有这个代码动画模板：${id}（可用：${MOTION_TEMPLATES.map((x) => x.id).join("、")}）`);
  const r = t.params.safeParse(params);
  if (!r.success) throw new Error(`「${t.name}」参数不对：${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("；")}`);
  const ctx = makeCtx(o.size, o.seconds, withBrand(motionTheme(o.theme), o.brandColors), o.fps ?? 30);
  return t.build(r.data as never, ctx);
}

export type { BuiltShot, MotionTemplate, ShotMark, TemplateCtx } from "./kit.ts";
