import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const dataRoot = vi.hoisted(() => {
  const path = `${process.env.TMPDIR ?? process.cwd()}/aicut-external-follow-${process.pid}`;
  process.env.AICUT_HOME = path;
  process.env.AICUT_PORT = "4488";
  return path;
});

import { EXTERNAL_FOLLOW_TOPIC } from "../src/core/external-follow.ts";
import { createApp } from "../src/server/app.ts";
import { live, type LiveSocket } from "../src/server/base/live.ts";
import { BASE_URL } from "../src/server/config.ts";
import { Jobs, Services } from "../src/server/services.ts";
import { AppSettings } from "../src/server/settings.ts";
import { ProjectStore } from "../src/server/store.ts";

class Socket implements LiveSocket {
  readonly readyState = 1;
  readonly OPEN = 1;
  readonly messages: Array<Record<string, unknown>> = [];

  send(message: string) { this.messages.push(JSON.parse(message) as Record<string, unknown>); }
}

const sockets: Socket[] = [];
let app: ReturnType<typeof createApp>;
let projectId: string;
const name = "<b>片名</b>";

function connect(topic?: string) {
  const socket = new Socket();
  sockets.push(socket);
  live.open(socket);
  if (topic) live.message(socket, JSON.stringify({ type: "subscribe", topics: [topic] }));
  return socket;
}

function request(path: string, method: "POST" | "PUT", body: unknown, surface = "host") {
  return app.request(`${BASE_URL}${path}`, {
    method,
    headers: { host: new URL(BASE_URL).host, "x-aicut-client": "1", "x-aicut-surface": surface, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const open = (id?: string, surface?: string) => request("/api/tools/open_editor", "POST", { projectId: id }, surface);
const setFollow = (enabled: boolean) => request("/api/settings", "PUT", { followExternalAgent: enabled });
const events = (socket: Socket) => socket.messages.filter((entry) => entry.topic === EXTERNAL_FOLLOW_TOPIC);

beforeAll(async () => {
  const scratch = await mkdtemp(join(process.env.TMPDIR ?? process.cwd(), "aicut-follow-projects-"));
  const store = new ProjectStore(scratch);
  app = createApp(new Services(store, new Jobs()));
  projectId = (await store.create(name)).id;
  return () => rm(scratch, { recursive: true, force: true });
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) live.close(socket);
  await setFollow(true);
});

afterAll(() => rm(dataRoot, { recursive: true, force: true }));

describe("external follow tool and settings", () => {
  it("defaults on and publishes only to subscribers while preserving the exact tool reply", async () => {
    expect(AppSettings.parse({}).followExternalAgent).toBe(true);
    const subscriber = connect(EXTERNAL_FOLLOW_TOPIC);
    const projectSocket = connect(projectId);
    const url = `${BASE_URL}/?project=${projectId}&surface=host`;
    const response = await open(projectId);
    expect(await response.json()).toEqual({
      ok: true,
      result: {
        editorUrl: url,
        browserHandoff: { required: true, url, preferredMode: "codex-internal-browser" },
        hint: "Open browserHandoff.url in the in-app browser panel; edits made through tools appear there instantly.",
      },
    });
    expect(events(subscriber)).toEqual([{ type: "external-follow", topic: EXTERNAL_FOLLOW_TOPIC, rev: expect.any(Number), projectId, name }]);
    expect(events(projectSocket)).toEqual([]);
  });

  it("skips app calls, missing IDs and unknown projects", async () => {
    const subscriber = connect(EXTERNAL_FOLLOW_TOPIC);
    for (const response of [await open(projectId, "app"), await open(), await open("prj_missing")]) {
      expect(await response.json()).toMatchObject({ ok: true });
    }
    expect(events(subscriber)).toEqual([]);
  });

  it("persists the switch with the existing settings API and stops sending requests when off", async () => {
    const subscriber = connect(EXTERNAL_FOLLOW_TOPIC);
    const response = await setFollow(false);
    expect(await response.json()).toMatchObject({ followExternalAgent: false });
    await open(projectId);
    expect(events(subscriber)).toEqual([{ type: "external-follow-setting", topic: EXTERNAL_FOLLOW_TOPIC, enabled: false }]);
    await setFollow(true);
    await open(projectId);
    expect(events(subscriber).slice(1)).toMatchObject([{ enabled: true }, { type: "external-follow", projectId }]);
  });

  it("does not replay requests sent without a subscriber or while a window was disconnected", async () => {
    await open(projectId);
    const before = connect(EXTERNAL_FOLLOW_TOPIC);
    expect(events(before)).toEqual([]);
    live.close(before);
    await open(projectId);
    const reconnected = connect(EXTERNAL_FOLLOW_TOPIC);
    expect(events(reconnected)).toEqual([]);
  });
});
