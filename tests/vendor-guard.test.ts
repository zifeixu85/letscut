import { describe, expect, it } from "vitest";
import { createApp, isPublicVendor } from "../src/server/app.ts";
import type { Services } from "../src/server/services.ts";
import { registerThreeRoute } from "../src/server/visuals/three.ts";

// The local-only guard lets sandboxed preview frames (Origin: null) load three.js from /vendor/three/, and nothing else.
describe("public three.js files and the local-only guard", () => {
  const app = createApp({} as Services, (a) => registerThreeRoute(a));
  const get = (path: string, init: { method?: string; origin?: string } = {}) =>
    app.request(`http://127.0.0.1:4412${path}`, { method: init.method ?? "GET", headers: { host: "127.0.0.1:4412", ...(init.origin ? { origin: init.origin } : {}) } });

  it("serves the library to a sandboxed page", async () => {
    const r = await get("/vendor/three/build/three.module.js", { origin: "null" });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/javascript");
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(r.headers.get("set-cookie")).toBeNull();
    expect((await get("/vendor/three/examples/jsm/postprocessing/UnrealBloomPass.js", { origin: "null" })).status).toBe(200);
  });

  it("does not let dot segments or encoded tricks reach anything else", async () => {
    for (const path of ["/vendor/three/../../api/projects", "/vendor/three/%2e%2e/%2e%2e/api/projects", "/vendor/three/%2E%2E%2F%2E%2E%2Fapi/projects", "/vendor/three/..%2f..%2fapi/projects", "/vendor/three/build/../../package.json"]) {
      expect([403, 404]).toContain((await get(path, { origin: "null" })).status);
    }
    expect([403, 404]).toContain((await get("/vendor/three/package.json", { origin: "null" })).status);
    expect([403, 404]).toContain((await get("/vendor/three/build/three.cjs", { origin: "null" })).status);
  });

  it("keeps every other rule: other origins elsewhere, writes, foreign hosts", async () => {
    expect((await get("/api/projects", { origin: "null" })).status).toBe(403);
    expect((await get("/vendor/three/x", { method: "POST", origin: "null" })).status).toBe(403);
    const foreign = await app.request("http://evil.example/vendor/three/build/three.module.js", { headers: { host: "evil.example" } });
    expect(foreign.status).toBe(403);
  });

  it("decides on the routed path, decoded and already normalized", () => {
    expect(isPublicVendor("GET", "/vendor/three/build/three.module.js")).toBe(true);
    expect(isPublicVendor("HEAD", "/vendor/three/examples/jsm/libs/x.js")).toBe(true);
    expect(isPublicVendor("POST", "/vendor/three/build/three.module.js")).toBe(false);
    expect(isPublicVendor("GET", "/vendor/three/%2e%2e/%2e%2e/api/projects")).toBe(false);
    expect(isPublicVendor("GET", "/vendor/three//build/x.js")).toBe(false);
    expect(isPublicVendor("GET", "/vendor/three/..\\..\\api")).toBe(false);
    // a decoded form that would land on the prefix does not count when the routed path is elsewhere
    expect(isPublicVendor("GET", "/api/projects/..%2f..%2fvendor/three/x.js")).toBe(false);
    expect(isPublicVendor("GET", "/vendor/three/%E0%A4%A")).toBe(false);
  });
});
