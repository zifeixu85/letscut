export type Theme = "dark" | "light" | "system";

let media: MediaQueryList | null = null;

export function applyTheme(theme: Theme): void {
  const resolve = () => (theme === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : theme);
  document.documentElement.dataset.theme = resolve();
  try { localStorage.setItem("aicut-theme", theme); } catch { /* storage may be unavailable */ }
  media?.removeEventListener("change", onChange);
  media = null;
  if (theme === "system") {
    media = matchMedia("(prefers-color-scheme: light)");
    media.addEventListener("change", onChange);
  }
  function onChange() { document.documentElement.dataset.theme = resolve(); }
}

export function currentTheme(): Theme {
  try { return (localStorage.getItem("aicut-theme") as Theme | null) ?? "dark"; } catch { return "dark"; }
}

applyTheme(currentTheme());
