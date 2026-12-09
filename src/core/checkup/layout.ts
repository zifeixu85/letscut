import { platformZones, type Size } from "../safe-area.ts";
import { boxArea, clockOf, findingOf, lasting, overlapArea, quote, type Box, type Finding, type TextSample } from "./model.ts";

export { platformZones };

/** Where text sits on the canvas: the frame, the safe margin, the platform's buttons (core/safe-area.ts). */

/** Text this close to the edge (fraction of the short side) may be cut by a screen or a player. */
export const EDGE_MARGIN = 0.02;
/** a pixel of rounding is not a problem */
const SLACK = 1;
/** Text this far into a platform area (share of the text) counts as covered. */
const ZONE_SHARE = 0.2;
/** Most of the captions in the same place: one cause, the captions' height, not one problem per line. */
const MOST = 0.5;

const isGone = (r: Box, { width: W, height: H }: Size) => r[2] <= 0 || r[0] >= W || r[3] <= 0 || r[1] >= H;

/** "outside": part of the text is off the frame; "edge": on it but within the margin; null: fine. */
export function edgeOf(r: Box, canvas: Size, margin: number): "outside" | "edge" | null {
  const { width: W, height: H } = canvas;
  if (r[0] < -SLACK || r[1] < -SLACK || r[2] > W + SLACK || r[3] > H + SLACK) return "outside";
  const m = margin * Math.min(W, H);
  return r[0] < m || r[1] < m || r[2] > W - m || r[3] > H - m ? "edge" : null;
}

/** Which sides the text leaves the frame on, and by how much. */
function overrun(r: Box, { width: W, height: H }: Size): string {
  const sides: Array<[string, number]> = [["左边", -r[0]], ["上边", -r[1]], ["右边", r[2] - W], ["下边", r[3] - H]];
  return sides.filter(([, px]) => px > SLACK).map(([side, px]) => `${side} ${Math.round(px)} 像素`).join("、");
}

/** Off both sides at once: a running ticker more often than a mistake. */
const widerThanFrame = (r: Box, { width: W }: Size) => r[0] < -SLACK && r[2] > W + SLACK;

const place = (s: TextSample, what: string) => ({ t: s.t, note: `${clockOf(s.t)} ${quote(s.text)}${what}` });

function captionsLow(lines: readonly TextSample[]): Finding[] {
  const [finding] = findingOf("suggest", "caption-low", "字幕整体偏低，可能被平台底部文案挡住", lines.map((s) => ({ t: s.t, note: "" })));
  return [{ ...finding!, detail: `共 ${lines.length} 句`, fix: "raise-captions" }];
}

export function layoutFindings(samples: readonly TextSample[], canvas: Size): Finding[] {
  const seen = samples.filter((s) => !isGone(s.rect, canvas));
  const over = seen.filter((s) => edgeOf(s.rect, canvas, EDGE_MARGIN) === "outside");
  const outside = lasting(over.filter((s) => !widerThanFrame(s.rect, canvas)));
  const wider = lasting(over.filter((s) => widerThanFrame(s.rect, canvas)));
  const rest = seen.filter((s) => edgeOf(s.rect, canvas, EDGE_MARGIN) !== "outside");
  const clipped = lasting(rest.filter((s) => s.clipped));
  const cut = lasting(rest.filter((s) => s.cut && !s.clipped));
  const edge = lasting(rest.filter((s) => edgeOf(s.rect, canvas, EDGE_MARGIN) === "edge"));
  const zones = platformZones(canvas);
  const zoneOf = (s: TextSample) => zones.find((z) => overlapArea(s.rect, z.box) / Math.max(1, boxArea(s.rect)) >= ZONE_SHARE);
  const covered = lasting(rest.filter((s) => zoneOf(s)));
  const lines = new Set(seen.filter((s) => s.from === "caption").map((s) => s.key)).size;
  const lowLines = covered.filter((s) => s.from === "caption" && zoneOf(s)!.name === "底部文案区");
  const allLow = lines > 0 && lowLines.length / lines >= MOST;
  const single = allLow ? covered.filter((s) => !lowLines.includes(s)) : covered;
  return [
    ...findingOf("must", "outside", "文字出画", outside.map((s) => place(s, `超出画面${overrun(s.rect, canvas)}`))),
    ...findingOf("suggest", "wide", "文字比画面还宽", wider.map((s) => place(s, "两头都在画面外，滚动字幕可以不管"))),
    ...findingOf("must", "clipped", "文字被框截断", clipped.map((s) => place(s, "放不下，被自己的框截断"))),
    ...findingOf("suggest", "cut", "文字被遮住一部分", cut.map((s) => place(s, "有一部分被外面的框挡住"))),
    ...findingOf("suggest", "edge", "文字太贴边", edge.map((s) => place(s, "离画面边缘太近"))),
    ...(allLow ? captionsLow(lowLines) : []),
    ...findingOf("suggest", "platform", "文字在平台按钮区", single.map((s) => place(s, `落在${zoneOf(s)!.name}`))),
  ];
}
