import { VIEWS, type EditorView } from "./view.ts";

/**
 * 编辑页顶上的看法切换：时间线 | 分镜 | 画布。共享的分段控件 .seg（docs/design-system.md：选一用单选组，方向键由
 * src/web/ui/radio-keys.ts 全应用管），不再有自己的一套样子（质感方向 A 第 2 步，76104c6d）。
 */
export function ViewSwitch({ view, onChange }: { view: EditorView; onChange: (v: EditorView) => void }) {
  return (
    <div className="seg" role="radiogroup" aria-label="看法">
      {VIEWS.map((v) => (
        <button key={v.id} role="radio" aria-checked={view === v.id} className={view === v.id ? "on" : ""} title={v.tip} onClick={() => onChange(v.id)} data-testid={`view-${v.id}`}>{v.label}</button>
      ))}
    </div>
  );
}
