import { PRODUCT } from "../src/core/product.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { HttpError, isConflict, isWindowOnly, NO_ROUTE, readResponse } from "../src/web/ui/http.ts";
import { layerCount, onKeyBubble, onKeyCapture, onPointerCapture, pushLayer, resetLayers, tabTarget } from "../src/web/ui/layers.ts";
import { WINDOW_HINT, WINDOW_HINT_WHY } from "../src/web/ui/pay.ts";
import { stepState } from "../src/web/ui/StepBar.tsx";

/** a stand-in DOM node: contains itself and its listed children */
const node = (...kids: object[]) => { const n = { contains: (t: unknown) => t === n || kids.includes(t as object) }; return n; };

function key(k: string, target: unknown = {}) {
  const e = { key: k, target, prevented: false, stoppedNow: false, stopped: false,
    preventDefault() { e.prevented = true; }, stopImmediatePropagation() { e.stoppedNow = true; }, stopPropagation() { e.stopped = true; } };
  return e;
}

describe("弹层栈", () => {
  beforeEach(() => resetLayers());

  it("模态弹层里 Tab 只在里面转：到头回到第一个，外面的焦点进来落在第一个（Shift 反过来）", () => {
    const items = ["关闭", "开放", "保存"];
    expect(tabTarget(items, "保存", false)).toBe("关闭");
    expect(tabTarget(items, "关闭", true)).toBe("保存");
    expect(tabTarget(items, "开放", false)).toBeNull();
    expect(tabTarget(items, null, false)).toBe("关闭");
    expect(tabTarget(items, "后面页面上的输入框", true)).toBe("保存");
    expect(tabTarget([], null, false)).toBeNull();
  });

  it("Esc 只关最上面一层，按键不再往下传", () => {
    const closed: string[] = [];
    pushLayer(() => closed.push("对话框"), () => null, { modal: true });
    pushLayer(() => closed.push("菜单"), () => null, { outside: true });
    const e = key("Escape");
    onKeyCapture(e);
    expect(closed).toEqual(["菜单"]);
    expect(e.prevented && e.stoppedNow).toBe(true);
  });

  it("没有登记的弹层时什么都不管（旧弹层照旧）", () => {
    const e = key("Escape");
    onKeyCapture(e);
    onKeyBubble(e);
    expect(e.prevented || e.stoppedNow || e.stopped).toBe(false);
  });

  it("模态弹层开着：焦点在外面的键直接拦下，在里面打字照常但不冒泡到时间线", () => {
    const input = {};
    const box = node(input);
    pushLayer(() => {}, () => box as unknown as Node, { modal: true });
    const outside = key(" ", {});
    onKeyCapture(outside);
    expect(outside.stoppedNow).toBe(true);
    const typing = key("s", input);
    onKeyCapture(typing);
    expect(typing.stoppedNow).toBe(false);
    onKeyBubble(typing);
    expect(typing.stopped).toBe(true);
  });

  it("菜单不拦打字；点外面关菜单，点里面不关", () => {
    const item = {};
    const menu = node(item);
    let open = true;
    const remove = pushLayer(() => { open = false; }, () => menu as unknown as Node, { outside: true });
    const typing = key("a", {});
    onKeyCapture(typing);
    onKeyBubble(typing);
    expect(typing.stoppedNow || typing.stopped).toBe(false);
    onPointerCapture({ target: item });
    expect(open).toBe(true);
    onPointerCapture({ target: {} });
    expect(open).toBe(false);
    remove();
    expect(layerCount()).toBe(0);
  });
});

const res = (status: number, body: unknown, type = "application/json") => ({
  ok: status >= 200 && status < 300, status, headers: new Headers({ "content-type": type }), json: async () => body,
});

describe("统一请求", () => {
  it("成功时原样返回数据", async () => {
    await expect(readResponse(res(200, { id: "a" }))).resolves.toEqual({ id: "a" });
  });

  it("窗口门禁用全应用同一句话", async () => {
    const e = await readResponse(res(403, { error: `请在 ${PRODUCT.name} 窗口里确认`, code: "window_only" })).catch((x: unknown) => x);
    expect(isWindowOnly(e)).toBe(true);
    expect((e as HttpError).message).toBe(WINDOW_HINT_WHY);
    expect(WINDOW_HINT_WHY.startsWith(WINDOW_HINT)).toBe(true);
  });

  it("409 带着服务端回的数据", async () => {
    const e = await readResponse(res(409, { error: "已经确认过了", code: "approved", plan: { id: 1 } })).catch((x: unknown) => x);
    expect(isConflict(e)).toBe(true);
    expect((e as HttpError).code).toBe("approved");
    expect((e as HttpError).data).toMatchObject({ plan: { id: 1 } });
  });

  it("出错给人看的话：服务端的原话，没有就带状态码", async () => {
    await expect(readResponse(res(400, { error: "名字不能空" }))).rejects.toThrow("名字不能空");
    await expect(readResponse(res(500, {}))).rejects.toThrow("请求失败（500）");
    await expect(readResponse(res(200, { error: "没找到这个项目" }))).rejects.toThrow("没找到这个项目");
  });

  it("服务端没有这条路由（回的是网页本身）时说请更新", async () => {
    await expect(readResponse(res(200, "<html>", "text/html"))).rejects.toThrow(NO_ROUTE);
  });
});

describe("步骤条", () => {
  const steps = [{ id: 1, name: "素材" }, { id: 2, name: "方向" }, { id: 3, name: "样片" }, { id: 4, name: "批量" }] as const;
  it("正在 / 做完 / 能去 / 还没到", () => {
    const reached = (id: number) => id <= 3;
    expect(steps.map((s) => stepState(steps, s.id, 2, reached))).toEqual(["done", "on", "open", "locked"]);
  });
});
