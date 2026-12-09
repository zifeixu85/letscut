import { readFileSync } from "node:fs";
import { describe, expect, inject, it } from "vitest";
import { blankComments, calls, codeFiles, matchClose, ratchet, source } from "./arch-lib.ts";
import { firstArg } from "./arch-rules.ts";

/** The scanner the architecture tests stand on: if it misreads code, the rules pass for the wrong reason. */
describe("架构测试的扫描器", () => {
  it("去掉注释，留下字符串、模板和正则", () => {
    const src = 'const a = "// not a comment"; // gone\nconst b = `x ${"/*"} y`; /* gone\ntoo */ const r = /\\/\\//g;';
    const out = blankComments(src);
    expect(out).toContain('"// not a comment"');
    expect(out).not.toContain("gone");
    expect(out).toContain('`x ${"/*"} y`');
    expect(out).toContain("/\\/\\//g");
    expect(out.split("\n")).toHaveLength(src.split("\n").length);
  });

  it("模板里的正则不当成字符串开头", () => {
    const src = "const q = (p) => `'${p.replace(/'/g, \"x\")}'`;\n// gone\nconst y = 1;";
    expect(blankComments(src)).not.toContain("gone");
  });

  it("除号不当成正则", () => {
    expect(blankComments("const x = a / b; // c")).toBe("const x = a / b;     ");
  });

  it("找配对的括号，跳过字符串里的括号", () => {
    const code = 'f(a, ")", { b: [1, 2] }) + 1';
    expect(code.slice(1, matchClose(code, 1))).toBe('(a, ")", { b: [1, 2] })');
  });

  it("找调用：不算方法调用和定义里的名字", () => {
    const code = "runStructured(p, S, { usage }); x.runStructured(1); runStructured<T>(q)";
    expect(calls(code, /runStructured/).map((c) => c.args)).toEqual(["p, S, { usage }", "q"]);
  });

  it("取第一个参数", () => {
    expect(firstArg(' join(dir, "project.json"), data')).toBe('join(dir, "project.json")');
  });

  it("棘轮：只在超过基线时报", () => {
    expect(ratchet({ a: 2, b: 1, c: 1 }, { a: 2, b: 3 })).toEqual({ over: ["c: 1（基线 0）"], fixed: ["b: 1（基线 3）"] });
  });

  it("快速组里读的是开跑前的快照（tests/arch-snapshot.ts）：每个文件都在，内容和去注释的结果对得上", () => {
    const path = inject("archSnapshot");
    expect(path, "快速组的 globalSetup 给了快照").toBeTruthy();
    const rows = new Map((JSON.parse(readFileSync(path, "utf8")) as Array<[string, string, string]>).map((r) => [r[0], r]));
    const files = codeFiles();
    expect(files.filter((f) => !rows.has(f)).length, "开跑后才新加的文件才不在快照里").toBeLessThanOrEqual(3);
    const one = rows.get("src/server/process.ts")!;
    expect(source("src/server/process.ts")).toEqual({ file: one[0], text: one[1], code: one[2] });
    expect(one[2]).toBe(blankComments(one[1]));
  });
});

