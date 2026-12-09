import { memo, useEffect, useMemo, useRef, useState } from "react";
import { t as tr } from "../../core/i18n/index.ts";
import { THREE_PATH, usesThree, withThree } from "../../core/visuals/three.ts";
import { withMotionRuntime } from "../../core/motion/page.ts";

/**
 * A motion graphic drawn live from its HTML (charts, cards, AI graphics): a sandboxed iframe at the canvas
 * size, scaled to the preview, whose CSS animations are paused and seeked to `t` — the same way the export
 * renderer draws each frame, so what you see is what is exported, in any output size, without waiting for
 * a render. The page cannot reach the editor or the network; a three.js graphic may load only the app's own
 * copy of the library (/vendor/three/).
 */

const csp = (scripts: string) => `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'${scripts}; img-src data: blob:; font-src data:">`;
// ready once the page has loaded (module scripts, e.g. three.js, have run) and its own setup (window.aicutReady)
const BRIDGE = `<script>(function(){
function seek(t){var a=document.getAnimations();for(var i=0;i<a.length;i++){a[i].pause();a[i].currentTime=t*1000;}try{if(typeof window.__motionSeek==="function")window.__motionSeek(t);else if(typeof window.render==="function")window.render(t);}catch(e){}}
addEventListener("message",function(e){var d=e.data;if(d&&typeof d.aicutSeek==="number")seek(d.aicutSeek);});
document.documentElement.style.background="transparent";
function ready(){Promise.resolve(window.aicutReady).catch(function(){}).then(function(){parent.postMessage({aicutGraphicReady:true},"*");});}
if(document.readyState==="complete")ready();else addEventListener("load",ready);
})();</script>`;

/** The graphic's HTML with a strict CSP and the seek bridge (and three.js from the app when it uses it). */
export function liveDocument(html: string, width: number, height: number): string {
  const three = usesThree(html) ? `${location.origin}${THREE_PATH}` : null;
  const page = withMotionRuntime(three ? withThree(html, three) : html);
  const CSP = csp(three ? ` ${three}/` : "");
  const base = `<style>html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent!important;}</style>`;
  // the policy comes first; the import map that withThree put at the top of <head> follows it
  const head = /<head[^>]*>/i.test(page) ? page.replace(/<head[^>]*>/i, (m) => `${m}${CSP}${base}`) : `<!doctype html><html><head><meta charset="utf-8">${CSP}${base}</head><body>${page}</body></html>`;
  return /<\/body>/i.test(head) ? head.replace(/<\/body>/i, `${BRIDGE}</body>`) : `${head}${BRIDGE}`;
}

interface Props {
  html: string;
  /** canvas size the HTML was written for */
  width: number;
  height: number;
  /** seconds into the graphic */
  t: number;
  /** CSS px per canvas px */
  scale: number;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}

export const LiveGraphic = memo(function LiveGraphic({ html, width, height, t, scale, className, style, title }: Props) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const doc = useMemo(() => liveDocument(html, width, height), [html, width, height]);

  useEffect(() => {
    setReady(false);
    const onMsg = (e: MessageEvent) => {
      if (e.source === ref.current?.contentWindow && (e.data as { aicutGraphicReady?: boolean })?.aicutGraphicReady) setReady(true);
    };
    addEventListener("message", onMsg);
    return () => removeEventListener("message", onMsg);
  }, [doc]);

  useEffect(() => {
    if (ready) ref.current?.contentWindow?.postMessage({ aicutSeek: Math.max(0, t) }, "*");
  }, [t, ready]);

  return (
    <iframe
      ref={ref}
      className={className}
      title={title ?? tr("editor.visual.graphic")}
      sandbox="allow-scripts"
      srcDoc={doc}
      tabIndex={-1}
      // same colour scheme as the document inside, or Chrome paints an opaque backdrop behind the iframe.
      // Once ready it inherits visibility: "visible" would show a preloaded, not-yet-active graphic over the current one
      style={{ width, height, border: 0, background: "transparent", colorScheme: "normal", transform: `scale(${scale})`, transformOrigin: "0 0", pointerEvents: "none", visibility: ready ? "inherit" : "hidden", ...style }}
    />
  );
});
