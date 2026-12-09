import { lang } from "../core/i18n/index.ts";

/**
 * Every request to the local server says which language this page speaks (`x-aicut-lang`), so an error comes back
 * in it (`{ error, code, params }`, docs/requests/app-error.md): the server looks the words up, the page shows `error`.
 * Only this page's own origin; a header the caller set is kept.
 */
const send = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const request = input instanceof Request ? input : null;
  const url = new URL(request ? request.url : String(input), location.href);
  if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return send(input, init);
  const headers = new Headers(init?.headers ?? request?.headers);
  if (!headers.has("x-aicut-lang")) headers.set("x-aicut-lang", lang());
  return send(input, { ...init, headers });
};

export {};
