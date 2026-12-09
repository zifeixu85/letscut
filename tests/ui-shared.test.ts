import { describe, expect, it } from "vitest";
import { countUi, lintUi, nativeDialogs, overUiBaseline, readUiBaseline, readUiRepo, sharedCopies } from "./ui-lint.ts";

/**
 * 共享控件只有一份，不用浏览器原生对话框（棘轮，基线在 tests/ui-baseline.json）。
 * 开工时（2026-11-13）有 10 处原生 confirm()、10 个第二份共享控件；迁到共享层后 `node tests/ui-lint.ts --write` 调低。
 */
describe("共享层只有一份", () => {
  it("没有哪个文件比基线多", () => {
    const findings = lintUi(readUiRepo());
    expect(overUiBaseline(readUiBaseline(), countUi(findings), findings)).toEqual([]);
  });

  it("认得出原生 confirm / alert，放过方法名和注释", () => {
    expect(nativeDialogs("if (!confirm(`删除？`)) return;")).toEqual(["confirm()"]);
    expect(nativeDialogs("window.alert('x'); window.confirm ( 'y' )")).toEqual(["alert()", "confirm()"]);
    expect(nativeDialogs("api.confirm(id); onConfirm(); confirmPlan(); // confirm (x)\n/* alert( */")).toEqual([]);
    expect(nativeDialogs("function confirm(x: string) {}")).toEqual([]);
  });

  it("认得出第二份共享控件的导出", () => {
    expect(sharedCopies("export function Modal() {}\nexport const Spinner = () => null;\nexport { Empty, Foo as TipLayer };")).toEqual(["Modal", "Spinner", "Empty", "TipLayer"]);
    expect(sharedCopies("function Modal() {}\nexport function ModalBody() {}\nexport type Empty = string;")).toEqual([]);
  });

  it("共享目录里导出这些名字不算", () => {
    const files = new Map([["src/web/components/Modal.tsx", "export function Modal() {}"], ["src/web/ui/Spinner.tsx", "export function Spinner() {}"], ["src/workbenches/clips/web/ui.tsx", "export function Empty() {}"]]);
    expect(lintUi(files).map((f) => f.file)).toEqual(["src/workbenches/clips/web/ui.tsx"]);
  });
});
