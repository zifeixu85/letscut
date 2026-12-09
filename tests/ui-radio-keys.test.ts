import { describe, expect, it, vi } from "vitest";
import { nextRadio } from "../src/web/ui/radio-keys.ts";

describe("单选组的方向键（审视清单第 29 条）", () => {
  it("→ ↓ 下一个，← ↑ 上一个，到头绕回", () => {
    expect(nextRadio(3, 0, "ArrowRight")).toBe(1);
    expect(nextRadio(3, 0, "ArrowDown")).toBe(1);
    expect(nextRadio(3, 2, "ArrowRight")).toBe(0);
    expect(nextRadio(3, 0, "ArrowLeft")).toBe(2);
    expect(nextRadio(3, 1, "ArrowUp")).toBe(0);
  });

  it("Home / End 到第一个、最后一个", () => {
    expect(nextRadio(4, 2, "Home")).toBe(0);
    expect(nextRadio(4, 1, "End")).toBe(3);
  });

  it("别的键、只有一项、焦点不在组里：不管", () => {
    expect(nextRadio(3, 0, "Enter")).toBeNull();
    expect(nextRadio(3, 0, " ")).toBeNull();
    expect(nextRadio(1, 0, "ArrowRight")).toBeNull();
    expect(nextRadio(3, -1, "ArrowRight")).toBeNull();
  });

  it.each(["pointerup", "pointercancel"])("%s 后保留已有鼠标焦点，之后立即 Tab 的焦点接管方向键", async (release) => {
    vi.resetModules();
    const { installRadioKeys } = await import("../src/web/ui/radio-keys.ts");
    const doc = new EventTarget();
    function dispatch(type: string, target?: object) {
      const event = new Event(type, { cancelable: true });
      Object.defineProperties(event, { target: { value: target }, key: { value: "ArrowRight" } });
      doc.dispatchEvent(event);
      return event;
    }

    const group = { querySelectorAll: (): object[] => radios };
    function radio(checked: boolean) {
      return {
        closest(selector: string) { return selector === '[role="radio"]' ? this : group; },
        getClientRects: () => [{}],
        getAttribute: (name: string) => name === "aria-checked" ? String(checked) : null,
        focus: vi.fn(),
        click: vi.fn(),
      };
    }
    const first = radio(true);
    const second = radio(false);
    const radios = [first, second];
    installRadioKeys(doc as unknown as Document);

    dispatch("pointerdown", first);
    dispatch("focusin", first);
    dispatch(release, first);
    expect(dispatch("keydown", first).defaultPrevented).toBe(false);
    expect(second.focus).not.toHaveBeenCalled();

    // Leave and return before a timer could run, as when focus changes immediately after the pointer ends.
    dispatch("focusin", {});
    dispatch("focusin", first);
    expect(dispatch("keydown", first).defaultPrevented).toBe(true);
    expect(second.focus).toHaveBeenCalledOnce();
    expect(second.click).toHaveBeenCalledOnce();
  });
});
