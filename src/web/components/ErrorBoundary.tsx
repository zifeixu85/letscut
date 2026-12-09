import { Component, type ReactNode } from "react";
import { t } from "../../core/i18n/index.ts";

interface State { error: Error | null }

/** Keeps a render error from blanking the whole editor: shows what happened and a way back. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("editor render error", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <strong>{t("editor.shell.crash.title")}</strong>
        <span className="muted small">{t("editor.shell.crash.saved")}</span>
        <code>{this.state.error.message}</code>
        <div className="row">
          <button className="btn primary" onClick={() => this.setState({ error: null })}>{t("task.retry")}</button>
          <button className="btn ghost" onClick={() => location.reload()}>{t("editor.shell.crash.reload")}</button>
        </div>
      </div>
    );
  }
}
