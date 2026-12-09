import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/noto-serif-sc";
import "@fontsource/noto-sans-arabic/500.css";
import "@fontsource/noto-sans-arabic/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles/tokens.css";
import "./styles/app.css";
// the shared layer after app.css: its states (selected, AI-made) win over a screen's own rules of the same weight
import "./ui/ui.css";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { CaptionRender } from "./captions/CaptionRender.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { installRadioKeys } from "./ui/radio-keys.ts";
import { markLang } from "./lib/lang.ts";

markLang();

if (new URLSearchParams(location.search).get("shell") === "desktop") {
  document.documentElement.classList.add("shell-desktop");
  sessionStorage.setItem("aicut-shell", "desktop");
} else if (sessionStorage.getItem("aicut-shell") === "desktop") document.documentElement.classList.add("shell-desktop");
// Windows: the window's own buttons sit at the top right, nothing at the left (styles/app.css)
if (/Windows/.test(navigator.userAgent)) document.documentElement.classList.add("os-windows");

const q = new URLSearchParams(location.search);
if (q.get("surface") === "audio") {
  // offline renderer for AI-generated music and sound effects (loads Tone.js only here)
  void import("./audio/render.ts").then(() => { document.title = "audio-ready"; });
} else {
  // the export renderer captures captions from a bare, transparent page
  const root = q.get("surface") === "captions" && q.get("project") ? <CaptionRender projectId={q.get("project")!} /> : <ErrorBoundary><App /></ErrorBoundary>;
  installRadioKeys();
  createRoot(document.getElementById("root")!).render(root);
}
