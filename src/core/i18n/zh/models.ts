/** the AI-and-model picker (src/web/panels/AgentModelPicker.tsx): home start box, chat, settings */
export const models = {
  defaultModel: "默认模型",
  followCodex: "跟随本机 Codex 设置",
  followCodexNow: (p: { name: string }) => `跟随本机 Codex 设置（${p.name}）`,
  followClaude: "跟随 Claude Code 设置",
  followClaudeNow: (p: { name: string }) => `跟随 Claude Code 设置 · 现在是 ${p.name}`,
  checking: "检测中",
  notInstalled: "未安装",
  notLoggedIn: "未登录",
  available: "可用",
  pickTip: "选择 AI 和模型",
  modelsOf: (p: { name: string }) => `${p.name} 的模型`,
  default: "默认",
  nowIs: (p: { name: string }) => `现在是 ${p.name}`,
  example: (p: { id: string }) => `如 ${p.id}`,
  modelNameOf: (p: { name: string }) => `${p.name} 的模型名`,
  useThis: "用这个",
  custom: "自己填…",
  unavailable: "暂不可用",
  // why a local AI cannot be used yet (src/server/runtimes.ts)
  missing: (p: { id: string }) => `没有找到 ${p.id} 命令。安装后点「重新检测」，或在设置里指定路径。`,
  broken: "找到了程序但无法运行",
  // Windows: no Codex chat until its sandbox is confirmed there (src/server/agent-sandbox.ts)
  notOnWindows: "Windows 版暂时不开放 Codex 对话：它的沙箱还没在 Windows 上确认管用。请在设置里换成 Claude Code。",
  claudeFolderLeft: (p: { path: string }) => `这一轮没有启动：这段对话用的工作文件夹不是这个项目自己的，里面的 ${p.path} 不能替你清掉，它的设置可能让 AI 绕开 Windows 上的限制。确认不是你自己放的就删掉它，再发一次。`,
  // the agent folder could not be made ready (src/server/agent-config-guard.ts): the turn ends there
  agentFolderFailed: (p: { why: string }) => `这一轮没有启动：AI 的工作文件夹准备不好（${p.why}）。`,
  loggedOut: (p: { command: string }) => `未登录：在终端运行 ${p.command} 完成登录`,
  // the CLI's own status says signed in, but the last turn was refused for its login
  refused: (p: { command: string }) => `上一轮因为登录过期被拒。在终端运行 ${p.command} 重新登录，然后点「重新检测」`,
  // a turn or a one-off call the local AI refused (src/server/agent-failure.ts): what to do, in words; the CLI's own
  // sentence is English and says nothing about this app
  loginFailed: (p: { name: string; command: string }) => `${p.name} 没有登录，或者登录已经过期。在终端运行 ${p.command} 重新登录，然后再试一次。`,
  limitFailed: (p: { name: string }) => `${p.name} 的额度或频率受限，请稍后再试。`,
  runFailed: (p: { name: string; reason: string }) => `${p.name} 执行失败：${p.reason}`,
  runFailedUnknown: (p: { name: string }) => `${p.name} 执行失败，请在设置中检查连接。`,
};
