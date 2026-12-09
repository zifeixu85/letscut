/**
 * In the app window, every change the editor sends carries the window secret (src/server/window-gate.ts), so
 * confirming a generation card or changing a spending limit works here and only here: a page anywhere else
 * (Codex's browser, a dev tab) has no secret, and the server asks the user to confirm in the app window.
 * The desktop preload hands the secret over (src/desktop/preload.cjs); in a plain browser this does nothing.
 */
type Bridge = { windowSecret?: () => Promise<string | null> };
const bridge = (window as unknown as { aicutDesktop?: Bridge }).aicutDesktop;

if (bridge?.windowSecret) {
  const secret = bridge.windowSecret().catch(() => null);
  const send = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : null;
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const url = new URL(request ? request.url : String(input), location.href);
    if (method === "GET" || method === "HEAD" || url.origin !== location.origin) return send(input, init);
    const s = await secret;
    if (!s) return send(input, init);
    const headers = new Headers(init?.headers ?? request?.headers);
    headers.set("x-aicut-window", s);
    return send(input, { ...init, headers });
  };
}

export {};
