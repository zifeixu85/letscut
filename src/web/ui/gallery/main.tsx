/**
 * 共享控件样板页（只在开发时用）：所有共享控件的全部状态，亮暗两套。新会话开工前先看这一页。
 * 打开：起前端（npx vite）后访问 /ui/gallery/ 。地址加 ?theme=light 或 ?theme=dark 固定一套主题（截图用）。
 *
 * 悬停、焦点、按下这几种状态没法静态摆出来，页面加载时把样式表里带 :hover / :focus-visible / :active 的规则
 * 复制一份换成 .force-hover / .force-focus / .force-active，这样每种状态都能并排看。只在这一页这么做。
 */
import "@fontsource-variable/noto-sans-sc";
import "../../styles/tokens.css";
import "../../styles/app.css";
import "../../components/components.css";
import "../ui.css";
import "./gallery.css";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { State } from "../../components/States.tsx";
import { TooltipLayer } from "../../components/Tooltip.tsx";
import { askConfirm } from "../ConfirmDialog.tsx";
import { Skeleton, Spinner, StepBar } from "../StepBar.tsx";
import { Sections } from "./sections.tsx";
import { TasksSection } from "./tasks-section.tsx";
import { AiSelectSection } from "./ai-select-section.tsx";
import { ChipOnSection } from "./chip-on-section.tsx";

const FORCED: Array<[RegExp, string]> = [[/:hover/g, ".force-hover"], [/:focus-visible/g, ".force-focus"], [/:focus(?![-\w])/g, ".force-focus"], [/:active/g, ".force-active"]];

/** copy every :hover / :focus / :active rule as a class rule, so each state can sit next to the others */
function forceStates(): void {
  const extra: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule && /:hover|:focus|:active/.test(r.selectorText)) {
        let sel = r.selectorText;
        for (const [re, cls] of FORCED) sel = sel.replace(re, cls);
        extra.push(`${sel} { ${r.style.cssText} }`);
      } else if ("cssRules" in r && (r as CSSGroupingRule).cssRules && !(r instanceof CSSStyleRule)) {
        visit((r as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try { visit(sheet.cssRules); } catch { /* a sheet we cannot read */ }
  }
  const style = document.createElement("style");
  style.textContent = extra.join("\n");
  document.head.append(style);
}

function Gallery() {
  const fixed = new URLSearchParams(location.search).get("theme");
  const [theme, setTheme] = useState(fixed === "light" ? "light" : "dark");
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { const t = setTimeout(forceStates, 300); return () => clearTimeout(t); }, []);
  const [step, setStep] = useState(2);
  return (
    <main className="gl">
      <header className="gl-head">
        <div>
          <h1>共享控件样板</h1>
          <p>每种控件只有一套，这里是它的全部状态。新写界面先在这里找；没有的，先加到共享层（src/web/ui）再用。规范：docs/design-system.md。</p>
        </div>
        <div className="seg" role="group" aria-label="主题">
          <button className={theme === "dark" ? "on" : ""} onClick={() => setTheme("dark")}>暗房</button>
          <button className={theme === "light" ? "on" : ""} onClick={() => setTheme("light")}>纸面</button>
        </div>
      </header>

      <Sections />

      <section className="gl-sec">
        <h2>步骤条 <code>StepBar</code></h2>
        <StepBar label="样板步骤" current={step} reached={(id) => id <= 4} onGo={setStep}
          steps={[
            { id: 1, name: "素材", desc: "放进视频、图片、音乐", summary: "12 个素材 · 40 镜可用" },
            { id: 2, name: "方向", desc: "一题一题定用途、时长、条数", summary: "带货 · 30s · 20 条" },
            { id: 3, name: "样片确认", desc: "先出 3 条样片，满意了再批量", summary: "3 条样片" },
            { id: 4, name: "批量生成", desc: "按确认的方向一次出齐", summary: "等样片确认" },
            { id: 5, name: "结果", desc: "挑选、预览、导出", summary: "—" },
          ]} />
        <p className="gl-note">四种状态从左到右：做完了（主色圈里一个 ✓）、当前（整格主色描边、浅主色底，编号实心主色白字，名字加粗）、能去（灰色实线圈）、还没到（灰色虚线圈，字变淡，不能点）。状态标记在轨道上亮暗两套都 ≥ 3:1（tests/ui-stepbar.test.ts）。点一下能切换；右上角切亮暗对照。</p>
      </section>

      <TasksSection />

      <AiSelectSection />
      <ChipOnSection />

      <section className="gl-sec">
        <h2>加载 <code>Spinner</code> · <code>Skeleton</code></h2>
        <div className="gl-row">
          <span className="gl-cell"><Spinner size="sm" /><small>sm · 按钮和行里</small></span>
          <span className="gl-cell"><Spinner /><small>md</small></span>
          <span className="gl-cell"><Spinner size="lg" label="加载中" /><small>lg · 单独占一块</small></span>
          <span className="gl-cell gl-wide"><Skeleton lines={3} /><small>骨架 · 文字</small></span>
          <span className="gl-cell"><Skeleton width={120} height={68} /><small>骨架 · 缩略图</small></span>
        </div>
      </section>

      <section className="gl-sec">
        <h2>空状态、出错、AI <code>State</code></h2>
        <div className="gl-grid3">
          <div className="gl-box"><State icon="✂" title="还没有切片任务" actions={<button className="btn primary sm">选择长视频</button>}>选一条长视频开始。识别和分析都在本机进行。</State></div>
          <div className="gl-box"><State tone="error" title="没读出这个文件" actions={<button className="btn sm">换一个文件</button>}>文件可能损坏，或者是不支持的格式。</State></div>
          <div className="gl-box"><State tone="ai" icon="✦" title="AI 正在看画面">大约 20 秒。可以先去做别的，好了会提醒。</State></div>
        </div>
        <h3 className="gl-sub">整页 <code>size="page"</code>：这一页只有这一件事时（新项目的第一屏、打不开的页面）</h3>
        <div className="gl-grid2" data-testid="gl-state-page">
          <div className="gl-box gl-page-box"><State size="page" icon={<span style={{ fontSize: 22 }}>✦</span>} title="想做什么视频，在左边说一句" actions={<button className="btn primary">让 AI 写分镜</button>}>比如「讲清楚为什么冰会浮在水上，1 分钟左右」。AI 先给 3 个方向，你挑一个，它写分镜、做成片。</State></div>
          <div className="gl-box gl-page-box"><State size="page" tone="error" icon={<span style={{ fontSize: 22 }}>✕</span>} title="分镜没读出来" actions={<button className="btn">再试一次</button>}>读分镜的时候出错了。</State></div>
        </div>
      </section>

      <section className="gl-sec">
        <h2>确认框 <code>askConfirm</code></h2>
        <div className="gl-row">
          <button className="btn" onClick={() => void askConfirm({ title: "重新分析？", body: "会生成新的方案，替换现在的方案。项目本身不变。", ok: "重新分析" })}>普通确认</button>
          <button className="btn danger" onClick={() => void askConfirm({ title: "删除切片任务「访谈第 3 期」？", body: "已经生成的切片项目和导出的文件会保留，源视频不受影响。", ok: "删除", danger: true })}>会丢东西的确认</button>
        </div>
        <p className="gl-note">Esc、点遮罩都算取消，只关这一层。会丢东西的那种，焦点默认在「取消」上，按钮是红的。</p>
      </section>
      <TooltipLayer />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Gallery /></StrictMode>);
