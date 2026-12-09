import type { ReactNode } from "react";

/** the plain-class controls (app.css): one row per control, one column per state */

const STATES = ["默认", "悬停", "焦点", "按下", "禁用", "选中"] as const;
type St = (typeof STATES)[number];
const cls = (s: St): string => ({ 默认: "", 悬停: "force-hover", 焦点: "force-focus", 按下: "force-active", 禁用: "", 选中: "on" })[s];

function Row({ name, note, render }: { name: ReactNode; note?: string; render: (s: St) => ReactNode }) {
  return (
    <div className="gl-tr">
      <div className="gl-th"><b>{name}</b>{note && <small>{note}</small>}</div>
      {STATES.map((s) => <div key={s} className="gl-td">{render(s)}</div>)}
    </div>
  );
}

const btn = (variant: string, label: string) => (s: St) => <button className={`btn ${variant} ${cls(s)}`} disabled={s === "禁用"}>{label}</button>;

export function Sections() {
  return (
    <>
      <section className="gl-sec">
        <h2>按钮和常用控件</h2>
        <div className="gl-table" role="table">
          <div className="gl-tr gl-hr"><div className="gl-th" />{STATES.map((s) => <div key={s} className="gl-td"><small>{s}</small></div>)}</div>
          <Row name=".btn.primary" note="一屏一个，做这一步的主要动作" render={btn("primary", "导出")} />
          <Row name=".btn" note="次要动作" render={btn("", "预览")} />
          <Row name=".btn.ghost" note="取消、收起" render={btn("ghost", "取消")} />
          <Row name=".btn.danger" note="删除、丢掉" render={btn("danger", "删除")} />
          <Row name=".btn.ai" note="交给 AI 做" render={btn("ai", "✦ 让 AI 改")} />
          <Row name=".icon-btn" note="只有图标的按钮必须有 aria-label" render={(s) => <button className={`icon-btn ${cls(s)}`} disabled={s === "禁用"} aria-label="吸附：拖动时贴住片段边缘">⌁</button>} />
          <Row name=".seg" note="选一（看法、主题、尺寸）" render={(s) => (
            <div className="seg"><button className={s === "选中" ? "" : "on"}>时间线</button><button className={`${s === "选中" ? "on" : ""} ${s !== "选中" ? cls(s) : ""}`} disabled={s === "禁用"}>分镜</button></div>
          )} />
          <Row name=".tabs" note="页签（左栏、设置）" render={(s) => (
            <div className="tabs gl-tabs"><button role="tab" className={s === "选中" ? "" : "on"}>文稿</button><button role="tab" className={`${s === "选中" ? "on" : ""} ${s !== "选中" ? cls(s) : ""}`} disabled={s === "禁用"}>素材</button></div>
          )} />
          <Row name=".chip" note="可点的标签、筛选" render={(s) => <button className={`chip ${cls(s)}`} disabled={s === "禁用"}>9:16</button>} />
          <Row name=".field" note="输入框" render={(s) => <input className={`field ${cls(s)}`} disabled={s === "禁用"} defaultValue={s === "默认" ? "" : "访谈第 3 期"} placeholder="项目名" aria-label="项目名" />} />
          <Row name=".switch" note="开关，开着是选中" render={(s) => <input type="checkbox" className={`switch ${cls(s)}`} disabled={s === "禁用"} defaultChecked={s === "选中"} aria-label="自动压低音乐" />} />
        </div>
        <p className="gl-note">「选中」那一列：分段是实心主色加白字，页签是主色下划线，标签和图标按钮是浅主色底。主色上的字现在还有深色的，等主题色方案定了一起改（tests/css-contrast.test.ts 的 KNOWN）。</p>
      </section>

      <section className="gl-sec">
        <h2>标签的语义色</h2>
        <div className="gl-row">
          <span className="chip">普通</span>
          <span className="chip on">选中</span>
          <span className="chip ai">✦ AI 写的</span>
          <span className="chip ok">已导出</span>
          <span className="chip warn">缺字体</span>
          <span className="chip link">链接样式</span>
        </div>
        <p className="gl-note">紫色只给 AI 做的东西；绿、黄、红只表示成功、警告、危险，别的东西不借用。</p>
      </section>

      <section className="gl-sec">
        <h2>菜单 <code>.menu</code></h2>
        <div className="gl-menu-host">
          <div className="menu" role="menu">
            <div className="menu-title">新建</div>
            <button role="menuitem"><span>＋</span><span><b>空白项目</b><em>从时间线开始</em></span></button>
            <button role="menuitem" className="force-hover"><span>✦</span><span><b>跟 AI 说一句</b><em>悬停的样子</em></span></button>
            <button role="menuitem"><span>⇣</span><span><b>打开剪映草稿</b><em>只读，不改原草稿</em></span></button>
          </div>
        </div>
      </section>
    </>
  );
}
