import { useEffect, useState } from "react";
import { BRAND } from "../../core/i18n/index.ts";
import { api, type Runtime } from "../lib/api.ts";
import { MyKeys } from "../keys/MyKeys.tsx";
import { keysApi } from "../keys/api.ts";
import "./onboarding.css";

/**
 * First run on a new Mac (docs/keys.md): two steps, nothing else. 1 · the AI partner: the Claude Code / Codex this Mac
 * already has, found and picked for the user. 2 · keys for the cloud features, which may be skipped: editing, captions
 * and export work without any. There is no account to create.
 */

type Agent = Runtime["id"];

function AgentStep({ agent, setAgent }: { agent: Agent | null; setAgent: (a: Agent) => void }) {
  const [list, setList] = useState<Runtime[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    void api.runtimes().then((rs) => {
      setList(rs);
      const ready = rs.find((r) => r.installed && r.loggedIn);
      if (ready && !agent) setAgent(ready.id);
    }).catch(() => setList([]));
  }, []);
  const copy = (cmd: string) => { void navigator.clipboard.writeText(cmd).then(() => setCopied(cmd), () => setCopied(null)); };
  return (
    <>
      <h2 className="ob-title">欢迎使用 {BRAND}</h2>
      <p className="ob-sub">对话剪辑用你电脑上已经登录的 AI，走你自己的订阅。</p>
      {!list ? <div className="skeleton-row" /> : (
        <ul className="ob-agents" role="radiogroup" aria-label="AI 搭档">
          {list.map((r) => {
            const cmd = r.id === "codex" ? "codex login" : "claude";
            return (
              <li key={r.id}>
                <button type="button" role="radio" aria-checked={agent === r.id} className={`ob-agent${agent === r.id ? " on" : ""}`} disabled={!r.installed} onClick={() => setAgent(r.id)}>
                  <span className="ob-radio" aria-hidden="true" />
                  <span><b>{r.name}</b><small>{!r.installed ? "这台 Mac 上没找到" : r.loggedIn ? "已登录" : "还没登录"}</small></span>
                  {r.installed && r.loggedIn && <span className="ob-found">找到了</span>}
                </button>
                {r.installed && !r.loggedIn && (
                  <span className="ob-hint small">在终端运行 <code>{cmd}</code> 登录 <button type="button" className="btn sm" onClick={() => copy(cmd)}>{copied === cmd ? "已复制" : "复制"}</button></span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="ob-note small">都没有也没关系，可以先手动剪，装好后在「设置 › AI 搭档」里检测。</p>
    </>
  );
}

export function Onboarding({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<1 | 2>(1);
  const [agent, setAgent] = useState<Agent | null>(null);
  const finish = async () => {
    await keysApi.guideDone().catch(() => {});
    onDone();
  };
  const next = async () => {
    if (agent) await api.saveSettings({ agent }).catch(() => {});
    setStep(2);
  };
  return (
    <div className="ob-backdrop" role="dialog" aria-modal="true" aria-labelledby="ob-heading">
      <div className="ob-card">
        <div className="ob-body" id="ob-heading">
          {step === 1 ? <AgentStep agent={agent} setAgent={setAgent} /> : (
            <>
              <h2 className="ob-title">配音、图片、视频用你自己的 Key</h2>
              <p className="ob-sub">填你在服务商那里的 Key，费用由服务商直接向你收。现在不填也行，用到时会提示。</p>
              <MyKeys compact />
            </>
          )}
        </div>
        <div className="ob-foot">
          <span className="ob-step small">{step} / 2</span>
          {step === 1
            ? <button type="button" className="btn primary" onClick={() => void next()}>下一步</button>
            : <span className="ob-actions"><button type="button" className="btn ghost" onClick={() => void finish()}>以后再说</button><button type="button" className="btn primary" onClick={() => void finish()}>开始使用</button></span>}
        </div>
      </div>
    </div>
  );
}
