// How many distinct scale values a page uses (radius, control height, font size, weight…), measured in a real page.
// Shared by scripts/ui-scale-count.mjs (the report) and tests/ui-scale-e2e.test.ts (the ratchet). Runs inside the page:
// pass it to page.evaluate(measure, scopeSelector).

/** what to count, in the order reports list them */
export const KINDS = ["radius", "height", "fontSize", "fontWeight", "type", "shadow", "border", "bg"];

export function measure(scope) {
  const root = scope ? document.querySelector(scope) : document.body;
  if (!root) return null;
  const out = { radius: {}, height: {}, fontSize: {}, fontWeight: {}, type: {}, shadow: {}, border: {}, bg: {} };
  const where = {};
  const add = (k, v, el) => {
    out[k][v] = (out[k][v] ?? 0) + 1;
    const key = `${k}|${v}`;
    const name = (el.getAttribute("class") || el.tagName.toLowerCase()).split(/\s+/).slice(0, 2).join(".");
    const list = (where[key] ??= []);
    if (list.length < 4 && !list.includes(name)) list.push(name);
  };
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.05) return null;
    return { r, s };
  };
  const clear = (c) => !c || c === "transparent" || /rgba\(.*,\s*0\)$/.test(c) || / \/ 0\)$/.test(c);
  const CONTROL = 'button, [role="button"], [role="tab"], [role="radio"], [role="menuitem"], [role="option"], select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="hidden"]), .chip';
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (el.closest("svg") || el.closest("video, canvas, .tl-ruler")) continue;
    const got = seen(el);
    if (!got) continue;
    const { r, s } = got;
    const sides = ["Top", "Right", "Bottom", "Left"].filter((d) => parseFloat(s[`border${d}Width`]) > 0 && s[`border${d}Style`] !== "none" && !clear(s[`border${d}Color`]));
    const hasBg = !clear(s.backgroundColor) || s.backgroundImage !== "none";
    const shadow = s.boxShadow !== "none" ? s.boxShadow : null;
    const rad = parseFloat(s.borderTopLeftRadius) || 0;
    if (rad > 0 && (hasBg || sides.length || shadow)) add("radius", rad >= Math.min(r.width, r.height) / 2 - 0.5 ? "胶囊/圆" : `${Math.round(rad * 2) / 2}`, el);
    if (el.matches(CONTROL) && r.height <= 48) add("height", `${Math.round(r.height)}`, el);
    const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (text) {
      const fs = `${Math.round(parseFloat(s.fontSize) * 2) / 2}`;
      add("fontSize", fs, el);
      add("fontWeight", s.fontWeight, el);
      add("type", `${fs}/${s.fontWeight}`, el);
    }
    if (shadow) add("shadow", shadow, el);
    for (const d of sides) add("border", s[`border${d}Color`], el);
    if (!clear(s.backgroundColor)) add("bg", s.backgroundColor, el);
  }
  return { out, where };
}
