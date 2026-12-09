import { vi } from "vitest";
// a web folder written untidily (double slash, trailing slash), with a sibling whose name starts the same
vi.hoisted(() => {
  const tmp = (process.env.TMPDIR ?? "/tmp").replace(/\/+$/, "");
  process.env.AICUT_HOME = `${tmp}/aicut-web-static-${process.pid}/home`;
  process.env.AICUT_WEB_DIST = `${tmp}//aicut-web-static-${process.pid}/web/`;
});

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, webFile } from "../src/server/app.ts";
import { DATA_ROOT } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { ProjectStore } from "../src/server/store.ts";

/**
 * src/server/app.ts 最后那段提供网页文件：目录写法不规整也照样提供；带 `..` 的请求拿不到网页目录外面的
 * 文件，名字以同样前缀开头的兄弟目录（…/web 旁边的 …/web-s2）也不行。
 */

const root = join((process.env.TMPDIR ?? "/tmp").replace(/\/+$/, ""), `aicut-web-static-${process.pid}`);
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  mkdirSync(join(root, "web/assets"), { recursive: true });
  writeFileSync(join(root, "web/index.html"), "<!doctype html><title>index</title>");
  writeFileSync(join(root, "web/assets/app.js"), "console.log('app')");
  mkdirSync(join(root, "web-s2"), { recursive: true });
  writeFileSync(join(root, "web-s2/secret.txt"), "SECRET");
  writeFileSync(join(root, "outside.txt"), "OUTSIDE");
  app = createApp(new Services(new ProjectStore(join(DATA_ROOT, "projects")), new Jobs()));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const get = async (path: string) => {
  const r = await app.fetch(new Request(`http://127.0.0.1${path}`, { headers: { host: "127.0.0.1" } }));
  expect(r.status, `${path}：本机的请求不该被拒`).not.toBe(403);
  return { status: r.status, type: r.headers.get("content-type") ?? "", body: await r.text() };
};

describe("提供网页文件", () => {
  it("请求路径对应哪个文件：在网页目录里面才算；.. 落到前缀相同的兄弟目录、目录外、绝对路径都不算", () => {
    const untidy = process.env.AICUT_WEB_DIST!;
    expect(webFile(untidy, "/assets/app.js")).toBe(join(root, "web/assets/app.js"));
    expect(webFile(untidy, "/")).toBe(join(root, "web/index.html"));
    expect(webFile(untidy, "/../web-s2/secret.txt")).toBeNull();
    expect(webFile(join(root, "web"), "/../web-s2/secret.txt")).toBeNull();
    expect(webFile(untidy, "/assets/../../outside.txt")).toBeNull();
    expect(webFile(untidy, "//etc/hosts")).toBeNull();
    expect(webFile(untidy, "/assets")).toBeNull();
    expect(webFile(untidy, "/missing.js")).toBeNull();
  });


  it("目录写成带双斜杠、结尾斜杠，照样拿到 js（不会全回成 index.html）", async () => {
    const js = await get("/assets/app.js");
    expect(js.body).toBe("console.log('app')");
    expect(js.type).toMatch(/javascript/);
    expect((await get("/")).body).toContain("<title>index</title>");
    expect((await get("/some/page")).body, "不认识的路径回首页").toContain("<title>index</title>");
  });

  // over HTTP the URL is made tidy before the app sees it ("/../x", "%2e%2e" become "/x"): the requests check the whole way, webFile above the edge cases
  it("带 .. 的请求拿不到网页目录外面的文件，名字前缀相同的兄弟目录也不行", async () => {
    for (const path of ["/%2e%2e/web-s2/secret.txt", "/assets/%2e%2e/%2e%2e/web-s2/secret.txt", "/..%2fweb-s2%2fsecret.txt", "/%2e%2e/outside.txt", "/..%2foutside.txt"]) {
      const r = await get(path);
      expect(r.body, path).not.toContain("SECRET");
      expect(r.body, path).not.toContain("OUTSIDE");
    }
  });
});
