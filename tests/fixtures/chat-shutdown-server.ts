// A stand-in server for tests/chat-shutdown.test.ts: the real shutdown sequence (src/server/base/shutdown.ts) with an
// AgentHub, and one turn of a slow stand-in AI (CLI: says one line, then keeps working). Writes {server, project} to
// OUT once the line has reached the reply, so the test can stop the server mid-turn. ROOT: the projects folder's parent;
// PROJECT: a project already there (its chat.json holds earlier conversations).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentHub, type ChatEvent } from "../../src/server/agent.ts";
import { stopOnSignals } from "../../src/server/base/shutdown.ts";
import { TaskRunner } from "../../src/server/base/tasks/runner.ts";
import { writeSettings } from "../../src/server/services.ts";
import { ProjectStore } from "../../src/server/store.ts";

const OUT = process.env.OUT!;
const GRACE = Number(process.env.GRACE ?? 2000);
await writeSettings({ agent: "codex", codexPath: process.env.CLI!, codexModel: "model-for-test" });
const store = new ProjectStore(join(process.env.ROOT!, "projects"));
const hub = new AgentHub(store);
stopOnSignals({ close: () => {}, tasks: new TaskRunner(), agents: hub }, GRACE);

const project = process.env.PROJECT!;
hub.on("event", (e: ChatEvent) => {
  if (e.type === "chat" && e.projectId === project && e.message.role === "assistant" && e.message.text.includes("先看一下")) {
    writeFileSync(OUT, JSON.stringify({ server: process.pid, project }));
  }
});
await hub.send(project, { text: "把开头剪短一点" }, "codex");
setInterval(() => {}, 60_000);
