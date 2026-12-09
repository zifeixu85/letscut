import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLayer } from "../ui/layers.ts";
import { modelName, nameIn } from "../../core/agent-models.ts";
import { I } from "../components/icons.tsx";
import type { ModelList, Runtime } from "../lib/api.ts";
import { checkRuntimes } from "../lib/runtimes.ts";
import { t } from "../../core/i18n/index.ts";

type AgentId = "codex" | "claude";

interface Props {
  agent: AgentId;
  model: Record<AgentId, string>;
  models: ModelList | null;
  runtimes: Runtime[] | null;
  onPick: (agent: AgentId, model: string) => void;
}

const AGENTS: Array<{ id: AgentId; name: string }> = [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude Code" }];

/**
 * Two-level picker: which local AI (Codex / Claude Code), then which of its models — names only, an alias with the version
 * it ran as last, and 「自己填…」 for a model the list has not caught up with (the same value as the settings).
 */
export function AgentModelPicker({ agent, model, models, runtimes, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<AgentId>(agent);
  const [above, setAbove] = useState(true);
  const [typing, setTyping] = useState<AgentId | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const intent = useRef<ReturnType<typeof setTimeout> | null>(null);
  // switch providers only once the pointer rests, so crossing a row on the way to a model doesn't switch
  const hoverSoon = (id: AgentId) => {
    if (intent.current) clearTimeout(intent.current);
    intent.current = setTimeout(() => setHover(id), 150);
  };
  const hoverNow = (id: AgentId) => {
    if (intent.current) clearTimeout(intent.current);
    setHover(id);
  };
  useEffect(() => () => { if (intent.current) clearTimeout(intent.current); }, []);

  const list = (id: AgentId) => (id === "codex" ? models?.codex ?? [] : models?.claude ?? []);
  const nameOf = (id: AgentId, m: string) => {
    if (!m) {
      if (id === "codex" && models?.codexDefault) return nameIn(list("codex"), models.codexDefault);
      return t("models.defaultModel");
    }
    return nameIn(list(id), m);
  };
  const defaultNote = (id: AgentId) => id === "codex"
    ? (models?.codexDefault ? t("models.followCodexNow", { name: nameOf("codex", "") }) : t("models.followCodex"))
    : (models?.claudeDefaultNow ? t("models.followClaudeNow", { name: modelName(models.claudeDefaultNow) }) : t("models.followClaude"));
  const pick = (id: AgentId, m: string) => { onPick(id, m); setTyping(null); setOpen(false); };
  const status = (id: AgentId) => {
    const r = runtimes?.find((x) => x.id === id);
    if (!runtimes) return { cls: "", text: t("models.checking") };
    if (!r?.installed) return { cls: "bad", text: t("models.notInstalled") };
    if (!r.loggedIn) return { cls: "warn", text: t("models.notLoggedIn") };
    return { cls: "ok", text: r.version?.replace(/^codex-cli\s*/, "").split(" ")[0] ?? t("models.available") };
  };

  useEffect(() => {
    if (!open) return;
    setHover(agent);
    setTyping(null);
  }, [open, agent]);
  // opening the menu looks again (a login made in a terminal since); until the answer, an AI that could not be used
  // says 「检测中」 instead of its old status
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!open) return;
    let shown = true;
    setChecking(true);
    void checkRuntimes().finally(() => { if (shown) setChecking(false); });
    return () => { shown = false; };
  }, [open]);
  // Esc / a press outside (not on the button) close it; Esc stops here (src/web/ui/layers.ts)
  useLayer(open, () => setOpen(false), [ref, btn], { outside: true });

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    setAbove(btn.current.getBoundingClientRect().top > 320);
  }, [open]);

  const st = status(agent);
  return (
    <div className="am-picker">
      <button ref={btn} className="am-button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} title={t("models.pickTip")}>
        <i className={`dot ${st.cls}`} />
        <span className="am-agent">{AGENTS.find((a) => a.id === agent)!.name}</span>
        <span className="am-model">{nameOf(agent, model[agent])}</span>
        <I.back size={12} className="am-chevron" />
      </button>
      {open && (
        <div ref={ref} className={`am-menu ${above ? "above" : "below"}`} role="menu">
          <div className="am-col agents">
            <div className="am-title">AI</div>
            {AGENTS.map((a) => {
              const s = status(a.id);
              const text = checking && s.cls !== "ok" ? t("models.checking") : s.text;
              return (
                <button key={a.id} role="menuitem" className={`am-item ${hover === a.id ? "hover" : ""} ${agent === a.id ? "on" : ""}`} onMouseEnter={() => hoverSoon(a.id)} onMouseLeave={() => { if (intent.current) clearTimeout(intent.current); }} onFocus={() => hoverNow(a.id)} onClick={() => hoverNow(a.id)}>
                  <i className={`dot ${s.cls}`} />
                  <span className="am-item-main"><b>{a.name}</b><em>{text}</em></span>
                  <I.back size={12} className="am-next" />
                </button>
              );
            })}
          </div>
          {/* both providers' lists share one cell, so the menu keeps its size (anchored above the button, a
              height change would move the provider under the pointer and make the hover flip back and forth) */}
          <div className="am-col models">
            {AGENTS.map((a) => (
              <div key={a.id} className={`am-models ${hover === a.id ? "" : "hidden"}`} aria-hidden={hover !== a.id}>
                <div className="am-title">{t("models.modelsOf", { name: a.name })}</div>
                <button role="menuitemradio" tabIndex={hover === a.id ? 0 : -1} aria-checked={agent === a.id && !model[a.id]} className={`am-item ${agent === a.id && !model[a.id] ? "on" : ""}`} onClick={() => pick(a.id, "")}>
                  <span className="am-item-main"><b>{t("models.default")}</b><em>{defaultNote(a.id)}</em></span>
                  {agent === a.id && !model[a.id] && <I.check size={13} />}
                </button>
                {[...list(a.id), ...(model[a.id] && !list(a.id).some((o) => o.id === model[a.id]) ? [{ id: model[a.id], name: modelName(model[a.id]) }] : [])].map((o) => {
                  const on = agent === a.id && model[a.id] === o.id;
                  return (
                    <button key={o.id} role="menuitemradio" tabIndex={hover === a.id ? 0 : -1} aria-checked={on} className={`am-item ${on ? "on" : ""}`} onClick={() => pick(a.id, o.id)}>
                      <span className="am-item-main"><b>{o.name}</b>{"now" in o && o.now && <em>{t("models.nowIs", { name: modelName(o.now) })}</em>}</span>
                      {on && <I.check size={13} />}
                    </button>
                  );
                })}
                {typing === a.id ? (
                  <form className="am-custom" onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get("model")?.toString().trim(); if (v) pick(a.id, v); }}>
                    <input name="model" className="field" autoFocus placeholder={t("models.example", { id: a.id === "claude" ? "claude-fable-5-2" : "gpt-6.1-sol" })} aria-label={t("models.modelNameOf", { name: a.name })} />
                    <button className="btn sm primary" type="submit">{t("models.useThis")}</button>
                  </form>
                ) : (
                  <button role="menuitem" tabIndex={hover === a.id ? 0 : -1} className="am-item" onClick={() => setTyping(a.id)}>
                    <span className="am-item-main"><b>{t("models.custom")}</b></span>
                  </button>
                )}
                {status(a.id).cls !== "ok" && runtimes && <p className="am-warn">{runtimes.find((r) => r.id === a.id)?.detail ?? t("models.unavailable")}</p>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
