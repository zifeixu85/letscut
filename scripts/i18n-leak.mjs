#!/usr/bin/env node
// Chinese that leaks into the English interface (docs/i18n.md 第六节): opens the home page and every page of the
// settings dialog in English, lists Chinese in text and in title / placeholder / aria-label / alt, and takes a picture
// of each. Text marked data-user-content (a project name, a transcript) or lang="…" (a language's own name) is skipped.
//
//   node scripts/i18n-leak.mjs <page address> <picture folder> [--width 1440] [--lang en|pseudo] [--schemes dark,light]
//   node scripts/i18n-leak.mjs http://localhost:5442 /tmp/leak
// Exit code 1 when anything leaked (in --lang en).
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { PRODUCT } from "../src/core/product.ts";

const args = process.argv.slice(2);
const flag = (name, d) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : d; };
const [base, outArg] = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!base || !outArg) { console.error("用法：node scripts/i18n-leak.mjs <页面地址> <截图目录> [--width 1440] [--lang en|pseudo] [--schemes dark,light]"); process.exit(2); }
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const W = Number(flag("--width", "1440"));
const H = W >= 1440 ? 900 : 768;
const LANG = flag("--lang", "en");
const SCHEMES = flag("--schemes", "dark,light").split(",");

/** runs in the page: Chinese outside user content, in text and in the attributes people read */
function leaks({ rootSel, brand, mark }) {
  const CJK0 = /[\u3400-\u9fff\uf900-\ufaff]/;
  // This edition's brand and names in quotes are expected to stay as written.
  const hasCjk = (s) => {
    const text = s.replaceAll(brand, "");
    return text !== mark && CJK0.test(text.replace(/“[^”]*”/g, ""));
  };
  const root = rootSel ? document.querySelector(rootSel) : document.body;
  if (!root) return [];
  const skip = (el) => !el || Boolean(el.closest("[data-user-content]")) || Boolean(el.closest("[lang]:not(html)")) || Boolean(el.closest("script,style,video,canvas,svg"));
  const where = (el) => { const parts = []; for (let x = el; x && x !== document.body && parts.length < 3; x = x.parentElement) parts.unshift(x.tagName.toLowerCase() + (x.classList[0] ? "." + x.classList[0] : "")); return parts.join(" > "); };
  const found = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim();
    if (!text || !hasCjk(text) || skip(n.parentElement)) continue;
    const r = n.parentElement.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    found.push({ where: where(n.parentElement), text: text.slice(0, 80) });
  }
  for (const el of root.querySelectorAll("[title],[placeholder],[aria-label],[alt]")) {
    if (skip(el)) continue;
    for (const a of ["title", "placeholder", "aria-label", "alt"]) {
      const v = el.getAttribute(a);
      if (v && hasCjk(v)) found.push({ where: `${where(el)} @${a}`, text: v.slice(0, 80) });
    }
  }
  return found;
}

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
// the language lives in the settings file (the page follows it on start): set it there, put it back at the end
const putLang = (language) => fetch(`${base}/api/settings`, { method: "PUT", headers: { "x-aicut-client": "1", "content-type": "application/json" }, body: JSON.stringify({ language }) }).then((r) => r.json());
const before = (await fetch(`${base}/api/settings`, { headers: { "x-aicut-client": "1" } }).then((r) => r.json())).language ?? "system";
await putLang("en");
// put the language back however the run ends (a crashed run used to leave the settings file in English)
let browser;
const all = [];
const edition = { brand: PRODUCT.name, mark: PRODUCT.mark };
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });

  for (const scheme of SCHEMES) {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: scheme, deviceScaleFactor: 1 });
    await ctx.addInitScript((l) => { try { localStorage.setItem("aicut-theme", "system"); localStorage.setItem("aicut-lang", l === "pseudo" ? "en" : l); } catch { /* none */ } }, LANG);
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => { if (m.type() === "error" || /\[i18n\]/.test(m.text())) errors.push(m.text().slice(0, 160)); });
    await page.goto(`${base}/${LANG === "pseudo" ? "?lang=pseudo" : ""}`);
    await page.waitForTimeout(2500);
    const shot = async (name, opts = {}) => page.screenshot({ path: join(out, `${name}-${W}-${scheme}.jpg`), type: "jpeg", quality: 72, timeout: 60000, ...opts });
    all.push(...(await page.evaluate(leaks, { ...edition, rootSel: null })).map((l) => ({ ...l, page: "首页" })));
    // the home page scrolls inside .home: the top, then the bottom
    await shot("home-top");
    await page.evaluate(() => { const h = document.querySelector(".home"); if (h) h.scrollTop = h.scrollHeight; });
    await page.waitForTimeout(500);
    await shot("home-bottom");
    await page.evaluate(() => { const h = document.querySelector(".home"); if (h) h.scrollTop = 0; });
    // the settings dialog: every page of its left column
    await page.locator(".hs-top .icon-btn").last().click();
    await page.waitForTimeout(1200);
    const tabs = await page.locator(".modal .set-nav button").all();
    for (let i = 0; i < tabs.length; i++) {
      await tabs[i].click();
      await page.waitForTimeout(700);
      const id = (await tabs[i].getAttribute("data-tab")) ?? String(i);
      all.push(...(await page.evaluate(leaks, { ...edition, rootSel: ".modal" })).map((l) => ({ ...l, page: `设置 › ${id}` })));
      await shot(`settings-${String(i).padStart(2, "0")}-${id}`);
    }
    if (errors.length) all.push(...errors.map((e) => ({ page: "控制台", where: scheme, text: e })));
    await ctx.close();
  }
  await browser.close();
} finally {
  await browser?.close().catch(() => {});
  await putLang(before);
}

const seen = new Set();
const unique = all.filter((l) => { const k = `${l.page}|${l.where}|${l.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
for (const l of unique) console.log(`${l.page}\t${l.where}\t${l.text}`);
console.log(`\n${LANG} · ${W} · ${SCHEMES.join("/")}：漏出来的中文 ${unique.filter((l) => l.page !== "控制台").length} 处；截图在 ${out}`);
if (LANG === "en" && unique.some((l) => l.page !== "控制台")) process.exitCode = 1;
