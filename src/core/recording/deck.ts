/**
 * 读网页 PPT 的结构、在页面里做脚本动作。页面加载完后装进主世界（render-page.cjs）。
 *
 * 认得的 PPT：带 window.Deck（slides、index、step、go、next、prev）和 window.Motion.stepCount 的网页演示，
 * 每页是一个 .slide，讲稿备注在页内的 aside.notes 里。认不出来的页面当普通网页：翻页退回按方向键。
 */

export interface DeckPage {
  /** 第几页（从 1 数） */
  n: number;
  /** 这一页有几步（翻到这页是第 0 步，之后每按一次多出一步） */
  steps: number;
  /** 放映时跳过的页 */
  hidden: boolean;
  /** 页上的字（不含备注），压成一行 */
  text: string;
  /** 讲稿备注 */
  notes: string;
  /** 每一步新出现的字：stepTexts[0] 是第 1 步（按 data-step 标的元素取）；不分步的页是空的 */
  stepTexts: string[];
  /** 页上标的章节名（有就写） */
  section?: string;
}

export interface DeckInfo {
  kind: "deck" | "page";
  title: string;
  pages: DeckPage[];
}

/** 一页最多留多少字给对齐（长页的尾巴对翻页点帮助不大） */
export const PAGE_TEXT_LIMIT = 1200;

const DECK_JS = String.raw`(function () {
  "use strict";
  var g = window;
  function squash(t) { return String(t || "").replace(/\s+/g, " ").trim(); }
  function isDeck() { return !!(g.Deck && g.Deck.slides && typeof g.Deck.go === "function" && g.Motion && typeof g.Motion.stepCount === "function"); }
  function textOf(slide) {
    var c = slide.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll(".notes,script,style,.chart-tip"), function (e) { e.remove(); });
    return squash(c.textContent).slice(0, ${PAGE_TEXT_LIMIT});
  }
  function key(name) {
    var code = name === "Space" ? " " : name;
    var t = document.activeElement || document.body;
    t.dispatchEvent(new KeyboardEvent("keydown", { key: code, code: name, bubbles: true, cancelable: true }));
    t.dispatchEvent(new KeyboardEvent("keyup", { key: code, code: name, bubbles: true, cancelable: true }));
  }
  function find(sel) {
    var el = document.querySelector(sel);
    if (!el) throw new Error("页面上找不到 " + sel);
    return el;
  }
  g.__recDeck = {
    inspect: function () {
      if (!isDeck()) return { kind: "page", title: squash(document.title), pages: [] };
      var pages = g.Deck.slides.map(function (s, i) {
        var notes = s.querySelector(".notes");
        var steps = +g.Motion.stepCount(s) || 0;
        var stepTexts = [];
        for (var k = 1; k <= steps; k++) {
          var parts = Array.prototype.filter.call(s.querySelectorAll("[data-step]"), function (el) { return (parseInt(el.getAttribute("data-step"), 10) || 1) === k; });
          stepTexts.push(squash(parts.map(function (el) { return el.textContent; }).join(" ")).slice(0, ${PAGE_TEXT_LIMIT}));
        }
        return {
          n: i + 1,
          steps: steps,
          stepTexts: stepTexts,
          hidden: s.hasAttribute("data-hidden"),
          text: textOf(s),
          notes: squash(notes && notes.textContent),
          section: squash(s.getAttribute("data-section") || "") || undefined,
        };
      });
      return { kind: "deck", title: squash(document.title), pages: pages };
    },
    where: function () { return isDeck() ? { page: g.Deck.index + 1, step: g.Deck.step } : null; },
    /** 做一个脚本动作；返回 false 表示这个动作在这个页面上做不了 */
    act: function (a) {
      var deck = isDeck();
      switch (a.kind) {
        case "go":
          if (deck) { g.Deck.go(a.page - 1, a.step != null ? { step: a.step, force: true } : { force: true }); return true; }
          location.hash = "#/" + a.page + (a.step ? "/" + a.step : "");
          return true;
        case "next": if (deck) g.Deck.next(); else key("ArrowRight"); return true;
        case "prev": if (deck) g.Deck.prev(); else key("ArrowLeft"); return true;
        case "click": find(a.selector).click(); return true;
        case "scroll":
          if (a.selector) find(a.selector).scrollIntoView({ block: "start", behavior: "instant" });
          else g.scrollTo({ top: a.y || 0, behavior: "instant" });
          return true;
        case "key": key(a.key); return true;
      }
      return false;
    },
  };
})();`;

/** 页面里的读取和动作源码（给录制器用） */
export const RECORDING_DECK_JS = DECK_JS;
