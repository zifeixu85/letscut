import { EDGE_MARGIN, edgeOf } from "../../core/checkup/layout.ts";
import { measureText } from "../checkup/measure.ts";
import type { ProbePage } from "./golden.ts";

/** Layout check of graphic and composition pages, measured the same way as the 出片体检 (checkup/measure.ts). */

export interface LayoutIssue { t: number; kind: "outside" | "edge" | "clipped"; text: string; rect: number[] }
export interface PageLayout { name: string; issues: LayoutIssue[]; /** the page could not be opened: it was not checked */ error?: string }

export async function checkLayout(pages: ProbePage[], margin = EDGE_MARGIN): Promise<PageLayout[]> {
  if (!pages.length) return [];
  const widest = pages[0]!;
  const measured = await measureText({ width: widest.width, height: widest.height, pages });
  return measured.pages.map((page, i) => {
    const size = { width: pages[i]!.width, height: pages[i]!.height };
    const issues = (page.seen ?? []).flatMap(({ t, texts }) => texts.flatMap((x) => {
      const edge = edgeOf(x.rect, size, margin);
      return [...(edge ? [{ t, kind: edge, text: x.text, rect: x.rect }] : []), ...(x.clipped ? [{ t, kind: "clipped" as const, text: x.text, rect: x.rect }] : [])];
    }));
    return { name: page.name, issues, ...(page.error ? { error: page.error } : {}) };
  });
}
