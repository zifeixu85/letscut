import { COMPOSITION_TEMPLATE, CompositionSource, bundleComposition } from "./bundle.ts";

/**
 * Compositions in the graphics registry (core/visuals/templates.ts): an asset keeps `{ template: "composition",
 * params: <source> }`, so it is rebuilt like any parameterised graphic (another size, an edit of its code or
 * data) and previewed live from its HTML.
 */
export const COMPOSITION_TEMPLATE_INFO = {
  id: COMPOSITION_TEMPLATE,
  name: "代码合成",
  hint: "一整段由代码画的画面：版式、全局图层和数据都在源码里，AI 可以读和改",
  group: "layer" as const,
  params: CompositionSource,
  seconds: 10,
  build: (params: never, ctx: { W: number; H: number; duration: number }) => ({ html: bundleComposition(CompositionSource.parse(params), { width: ctx.W, height: ctx.H }, ctx.duration) }),
};
