import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Clip, Project, Track } from "../src/core/model.ts";
import { createProject } from "../src/core/project.ts";
import { TextLayer } from "../src/web/captions/CaptionView.tsx";

// A free text (titles on the text track) as the preview and the export draw it (both through TextLayer).
const project = (): Project => createProject("文字", { width: 720, height: 1280 });
const track: Track = { id: "trk_t", kind: "text", name: "文字", muted: false, hidden: false, locked: false, clips: [] };
const clip = (more: Partial<Clip> = {}): Clip => ({ id: "c1", start: 0, duration: 1_000_000, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: "你知道吗", ...more });
const draw = (c: Clip) => renderToStaticMarkup(createElement(TextLayer, { clip: c, track, project: project(), scale: 0.5, zIndex: 3 }));

describe("a free text", () => {
  // these are what texts made before the 文字 panel's box width, line height, letter spacing and effect looked like:
  // without those settings a text must look exactly as it did
  it("draws as before when it uses none of the new settings", () => {
    expect(draw(clip())).toBe(BEFORE.plain);
    expect(draw(clip({ style: { color: "#FFCC33", strokeWidth: 0, align: "left", y: 0.3 }, transform: { x: 0.1, y: 0.05, scale: 1.2, rotation: 0, opacity: 1 } }))).toBe(BEFORE.left);
    expect(draw(clip({ text: "第一行\n第二行", style: { background: "#000000", align: "right" } }))).toBe(BEFORE.boxed);
  });

  it("lays out a box of its own width, centred where it stands, its lines aligned in it", () => {
    const html = draw(clip({ text: "咖啡馆的招牌菜单\n都是怎么来的？", style: { align: "left", width: 0.4, lineHeight: 1.85, letterSpacing: 0.05 }, transform: { x: 0.16, y: 0, scale: 1, rotation: 0, opacity: 1 } }));
    expect(html).toContain("left:66%");
    expect(html).toContain("transform:translate(-50%, -100%)");
    expect(html).toContain("width:40%");
    expect(html).toContain("max-width:none");
    expect(html).toContain("white-space:pre-wrap");
    expect(html).toContain("text-align:left");
    expect(html).toContain("line-height:1.85");
    expect(html).toContain("letter-spacing:0.05em");
  });

  it("takes a letter spacing of 0 as asked (a 剪映 text), not the layer's own 0.02 em", () => {
    expect(draw(clip({ style: { letterSpacing: 0 } }))).toContain("letter-spacing:0em");
  });

  it("draws a glow or a shadow in its colour", () => {
    expect(draw(clip({ style: { effect: { kind: "glow", color: "#F5C34B" } } }))).toMatch(/text-shadow:0 0 [\d.]+px #F5C34B, 0 0 [\d.]+px #F5C34B/);
    expect(draw(clip({ style: { effect: { kind: "shadow", color: "#000000" } } }))).toMatch(/text-shadow:[\d.]+px [\d.]+px [\d.]+px #000000/);
  });
});

const BEFORE = {
  "plain": "<div class=\"pv-text  \" data-clip=\"c1\" style=\"z-index:3;top:45%;left:50%;right:auto;transform:translate(-50%, -100%);font-size:32px;color:#FFFFFF;font-weight:800;-webkit-text-stroke:2.67px #000000;text-align:center\">你知道吗</div>",
  "left": "<div class=\"pv-text  \" data-clip=\"c1\" style=\"z-index:3;top:35%;left:8%;right:auto;transform:translate(0, -100%);font-size:38.4px;color:#FFCC33;font-weight:800;text-align:left\">你知道吗</div>",
  "boxed": "<div class=\"pv-text  \" data-clip=\"c1\" style=\"z-index:3;top:45%;left:auto;right:8%;transform:translate(0, -100%);font-size:32px;color:#FFFFFF;font-weight:800;background:#000000;padding:3.84px 11.2px;border-radius:5.76px;text-align:right\">第一行\n第二行</div>"
};
