import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { t } from "../../core/i18n/index.ts";
import { templateById } from "../../core/captions.ts";
import { TextStyle, type Clip } from "../../core/model.ts";
import type { Scene } from "../../core/scenes.ts";
import { CaptionView } from "../captions/CaptionView.tsx";
import "./scenes.css";

const LINE_US = 2_400_000;
const LOOP_MS = 3_200;
/** caption time shown while the preview is still (keywords already emphasised) */
const POSTER_US = 1_750_000;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Caption time that loops while `playing`; a fixed poster frame otherwise. */
function useLoopTime(playing: boolean): number {
  const [t, setT] = useState(POSTER_US);
  useEffect(() => {
    if (!playing || reducedMotion()) { setT(POSTER_US); return; }
    let raf = 0;
    let last = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      if (now - last > 33) { last = now; setT(Math.min(LINE_US - 1, ((now - t0) % LOOP_MS) * 1000)); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  return t;
}

/** Scales the caption down to the frame width. */
function FitCaption({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(1);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const cv = box.querySelector<HTMLElement>(".cv");
      if (!cv) return;
      const avail = box.clientWidth * 0.92;
      setK(cv.offsetWidth > avail ? avail / cv.offsetWidth : 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);
  return <div className="sp-cap" ref={ref}><div style={{ transform: k < 1 ? `scale(${k.toFixed(3)})` : undefined, transformOrigin: "50% 100%" }}>{children}</div></div>;
}

export interface ScenePreviewProps {
  scene: Scene;
  playing: boolean;
  /** "card" in the gallery, "hero" in the detail drawer */
  size?: "card" | "hero" | "mini";
  className?: string;
}

/**
 * A scene's live preview, drawn entirely in code: a small HTML/CSS animation of its look (no footage, no
 * copied films) plus a real caption in the scene's template with its emphasis. Still until `playing`.
 */
export function ScenePreview({ scene, playing, size = "card", className }: ScenePreviewProps) {
  const t = useLoopTime(playing);
  const tpl = templateById(scene.caption);
  const style = useMemo(() => TextStyle.parse(tpl.style), [tpl]);
  const clip = useMemo<Clip>(() => ({ id: `sp_${scene.id}`, start: 0, duration: LINE_US, in: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, text: scene.sample.line, keywords: scene.sample.keywords }), [scene]);
  const px = size === "hero" ? 22 : size === "mini" ? 10 : 13;
  const vars = {
    "--sp-bg": scene.palette.bg, "--sp-bg2": scene.palette.bg2, "--sp-ink": scene.palette.ink, "--sp-ac": scene.palette.accent, "--sp-ac2": scene.palette.accent2,
  } as CSSProperties;
  return (
    <div className={`sp sp-${size} ${className ?? ""}`} data-playing={playing && !reducedMotion() ? "true" : undefined} style={vars} aria-hidden="true">
      <div className="sp-frame">
        <Art scene={scene} />
        <FitCaption><CaptionView clip={clip} tpl={tpl} style={style} lines={["src"]} sourceLang="zh" t={t} px={px} /></FitCaption>
      </div>
    </div>
  );
}

const Person = ({ className = "", style }: { className?: string; style?: CSSProperties }) => <div className={`sp-person ${className}`} style={style}><i /><b /></div>;

/** The mini scene behind the caption. Every moving part has class `a` (looping, paused until playing). */
function Art({ scene }: { scene: Scene }) {
  const title = scene.sample.title;
  switch (scene.art) {
    case "talk":
      return (<>
        <div className="sp-paper" />
        <Person className="a push" />
        <div className="talk-title a"><span>{title}</span><i className="a" /></div>
        <div className="talk-steps">{["01", "02", "03"].map((n, i) => <b key={n} className="a" style={{ "--d": `${i * 0.18}s` } as CSSProperties}>{n}</b>)}</div>
      </>);
    case "quote":
      return (<>
        <div className="quote-word a"><span>{title}</span></div>
        <i className="quote-slash a" />
      </>);
    case "board":
      return (<>
        <div className="board-dots" />
        <svg className="board-svg" viewBox="0 0 200 120" preserveAspectRatio="xMidYMid meet">
          <rect className="a draw" x="14" y="38" width="44" height="28" rx="4" />
          <path className="a draw d1" d="M60 52 H82" />
          <rect className="a draw d1" x="84" y="38" width="44" height="28" rx="4" />
          <path className="a draw d2" d="M130 52 H152" />
          <rect className="a draw d2" x="154" y="38" width="36" height="28" rx="4" />
          <ellipse className="a draw hl d3" cx="106" cy="52" rx="32" ry="22" />
        </svg>
        <div className="board-pip"><Person className="tiny" /></div>
      </>);
    case "screen":
      return (<>
        <div className="screen-grid" />
        <div className="screen-win"><i className="dots" /><i className="side" /><i className="row r1" /><i className="row r2" /><i className="btn" /><i className="ring a" /></div>
        <svg className="screen-cursor a" viewBox="0 0 24 24"><path d="M5 3l14 8-6 1.5L10 19z" /></svg>
        <div className="screen-step">{title}</div>
      </>);
    case "phone":
      return (<>
        <div className="phone-glow" />
        <div className="phone a"><i className="notch" />{[0, 1, 2].map((i) => <i key={i} className="card a" style={{ "--d": `${i * 0.25}s` } as CSSProperties} />)}</div>
        <div className="phone-callout a"><b>{title}</b></div>
      </>);
    case "stage":
      return (<>
        <div className="stage-spot a" />
        <div className="stage-word a">{title}</div>
        <i className="stage-line a" />
      </>);
    case "product":
      return (<>
        <div className="prod-bottle a"><i /></div>
        <div className="prod-old">¥89</div>
        <div className="prod-price a">{title}</div>
        <i className="spark a" /><i className="spark a s2" />
      </>);
    case "story":
      return (<>
        <div className="story-cup a"><i className="steam a" /><i className="steam a s2" /></div>
        <div className="story-title a">{title}</div>
        <div className="letterbox" />
      </>);
    case "shop":
      return (<>
        <div className="shop-awning" />
        <div className="shop-door" />
        <div className="shop-tag a">{title}</div>
        <div className="shop-stars">{[0, 1, 2, 3, 4].map((i) => <i key={i} className="a" style={{ "--d": `${i * 0.12}s` } as CSSProperties}>★</i>)}</div>
      </>);
    case "duo":
      return (<>
        <div className="duo-bg" />
        <Person className="duo-l" />
        <Person className="duo-r" />
        <div className="duo-name a"><b>{t("editor.scenes.sample.guest")}</b><span>{t("editor.scenes.sample.guestRole")}</span></div>
      </>);
    case "wave":
      return (<>
        <div className="wave-badge">{title}</div>
        <div className="wave-bars">{Array.from({ length: 21 }, (_, i) => <i key={i} className="a" style={{ "--d": `${(i % 7) * 0.11}s`, "--h": `${30 + ((i * 37) % 60)}%` } as CSSProperties} />)}</div>
        <div className="wave-avatars"><i /><i /></div>
      </>);
    case "portrait":
      return (<>
        <div className="por-window a" />
        <Person className="por-person" />
        <div className="por-title a">{title}</div>
        <div className="sp-grain" />
      </>);
    case "polaroid":
      return (<>
        {[0, 1, 2].map((i) => <div key={i} className={`pola a p${i}`} style={{ "--d": `${i * 0.2}s` } as CSSProperties}><i /></div>)}
        <div className="pola-date a">{title}</div>
      </>);
    case "map":
      return (<>
        <div className="map-sun" />
        <div className="map-hill h1 a" /><div className="map-hill h2 a" />
        <svg className="map-route" viewBox="0 0 200 120"><path className="a draw" d="M30 92 C 70 40, 120 110, 170 46" /><circle cx="30" cy="92" r="4" /><circle className="a pin" cx="170" cy="46" r="5" /></svg>
        <div className="map-name a">{title}</div>
      </>);
    case "plate":
      return (<>
        <div className="plate a"><i className="f1" /><i className="f2" /><i className="f3" /></div>
        <i className="plate-steam a" />
        <div className="plate-step">{title}</div>
      </>);
    case "manga":
      return (<>
        <div className="manga-lines a" />
        <div className="manga-panel" />
        <div className="manga-boom a">{title}</div>
      </>);
    case "city":
      return (<>
        <div className="city-sky" />
        <div className="city-line">{[38, 62, 48, 80, 55, 70, 42, 66].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}</div>
        <div className="city-title a" data-text={title}>{title}</div>
        <div className="scan" />
      </>);
    case "vhs":
      return (<>
        <div className="vhs-img a" />
        <div className="vhs-play">{title}</div>
        <div className="vhs-tc">SP 00:12:07</div>
        <i className="vhs-track a" />
        <div className="sp-grain" />
      </>);
    case "seal":
      return (<>
        <div className="seal-cloud a" /><div className="seal-cloud c2 a" />
        <div className="seal-title a">{title}</div>
        <div className="seal-stamp a">印</div>
      </>);
    case "inkwash":
      return (<>
        <div className="ink-blot a" />
        <div className="ink-hill" /><div className="ink-hill i2" />
        <div className="ink-text a">{title}</div>
        <i className="ink-seal" />
      </>);
    case "pixel":
      return (<>
        <div className="px-ground" />
        <div className="px-hero a" />
        <i className="px-coin a" /><i className="px-coin a c2" />
        <div className="px-level">{title}</div>
        <div className="px-score a">+100</div>
      </>);
    case "ticker":
      return (<>
        <Person className="anchor" />
        <div className="news-l3 a"><b>{title}</b><span>{t("editor.scenes.sample.newsTag")}</span></div>
        <div className="news-ticker"><span className="a">{t("editor.scenes.sample.newsTicker")}</span></div>
        <i className="news-live a">LIVE</i>
      </>);
    case "chart":
      return (<>
        <div className="chart-bars">{[34, 48, 40, 62, 92].map((h, i) => <i key={i} className={`a ${i === 4 ? "hi" : ""}`} style={{ "--h": `${h}%`, "--d": `${i * 0.12}s` } as CSSProperties} />)}</div>
        <div className="chart-num a">{title}</div>
      </>);
    case "specs":
      return (<>
        <div className="specs-dev a" />
        <div className="specs-card a">{title}</div>
        <div className="specs-card c2 a">{t("editor.scenes.sample.weight")}</div>
        <svg className="specs-ring" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" /><circle className="a fill" cx="20" cy="20" r="16" /></svg>
      </>);
    case "lantern":
      return (<>
        <i className="lan a" /><i className="lan a l2" />
        <div className="fest-title a">{title}</div>
        <div className="paper-wave w1" /><div className="paper-wave w2" />
        <i className="spark a" /><i className="spark a s2" />
      </>);
    case "mosaic":
      return (<>
        <div className="mosaic">{Array.from({ length: 12 }, (_, i) => <i key={i} className="a" style={{ "--d": `${(i % 6) * 0.1}s`, "--hue": `${(i * 47) % 360}` } as CSSProperties} />)}</div>
        <div className="recap-year a">{title}</div>
      </>);
    default:
      return null;
  }
}
