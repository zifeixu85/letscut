import type { AnchorRef } from "../storyboard/contract.ts";
import type { EffectiveFacts } from "./facts.ts";

/**
 * 品牌事实当锚点: a logo or a product screen is a fact (it may not be made up) and, once it appears in two shots, also an
 * anchor (it has to look the same every time). The storyboard builds anchors straight from the facts, so the
 * reference picture is the real file and the look says it is used as it is. Colours and fonts become one anchor
 * each, without pictures (配色 / 字体, as AnchorRef allows).
 *
 * Anchor ids are `brand:<fact id>`: the storyboard can tell where an anchor came from and read it again when the
 * fact changes.
 */

export const BRAND_ANCHOR = "brand:";
export const brandAnchorId = (factId: string): string => `${BRAND_ANCHOR}${factId}`;
/** The fact behind an anchor made from one, else null. */
export const factIdOf = (anchorId: string): string | null => (anchorId.startsWith(BRAND_ANCHOR) ? anchorId.slice(BRAND_ANCHOR.length) : null);

const COLORS = "colors";
const FONTS = "fonts";
const ON = { dark: "用在深色底上", light: "用在浅色底上", any: "深浅底都能用" } as const;
const ROLE = { main: "主色", accent: "强调色", background: "底色", caption: "字幕色", text: "文字色", other: "" } as const;

/**
 * Anchors from facts. `assetIds` maps a logo / screenshot fact id to its image asset in the project (only those with
 * one get an anchor: an anchor without its real picture would invite a redrawn one). `only`: fact ids to keep
 * ("colors" and "fonts" stand for the colour and font anchors); all when unset.
 */
export function anchorsFromFacts(f: EffectiveFacts, assetIds: ReadonlyMap<string, string>, only?: readonly string[]): AnchorRef[] {
  const want = (id: string) => !only || only.includes(id);
  const brand = f.brand ? `${f.brand} ` : "";
  const out: AnchorRef[] = [];
  for (const l of f.logos) {
    const asset = assetIds.get(l.id);
    if (!want(l.id) || !asset) continue;
    out.push({ id: brandAnchorId(l.id), kind: "logo", name: `${brand}logo${l.on === "any" ? "" : `（${l.on === "dark" ? "深色底" : "浅色底"}）`}`, look: `用原文件，不重画、不改色、不变形；${ON[l.on]}${l.note ? `；${l.note}` : ""}`, refAssetIds: [asset] });
  }
  for (const s of f.screenshots) {
    const asset = assetIds.get(s.id);
    if (!want(s.id) || !asset) continue;
    out.push({ id: brandAnchorId(s.id), kind: "产品界面", name: s.what, look: "真实截图照用，不生成或改画界面；可以缩放、加边框和阴影", refAssetIds: [asset] });
  }
  if (f.colors.length && want(COLORS)) {
    out.push({ id: brandAnchorId(COLORS), kind: "配色", name: `${brand}品牌色`, look: f.colors.map((c) => `${c.name || ROLE[c.role]} ${c.hex}${c.use ? `（${c.use}）` : ""}`).join("；"), refAssetIds: [] });
  }
  if (f.fonts.length && want(FONTS)) {
    out.push({ id: brandAnchorId(FONTS), kind: "字体", name: `${brand}品牌字体`, look: f.fonts.map((x) => `${x.role === "title" ? "标题" : x.role === "body" ? "正文" : "其他"} ${x.family}${x.weight ? ` ${x.weight}` : ""}`).join("；"), refAssetIds: [] });
  }
  return out;
}
