import { useRef, useState, type ReactNode } from "react";
import { askConfirm } from "../ui/ConfirmDialog.tsx";
import { useLayer } from "../ui/layers.ts";
import { FILM_TRANSITIONS, lossText, SOUND_NAME, switchLoss, transitionId, type Sound } from "../../core/storyboard/model.ts";
import type { BoardView } from "./api.ts";
import { ideaOf } from "./idea.ts";
import { Versions } from "./Versions.tsx";
import { secs } from "./ui.tsx";

/**
 * 作品名片：片名、你的想法、你做的三个选择（方向、风格、声音）。方向和声音点一下就能换回当初的选项；
 * 风格跟着方向走。右边放卡片 / 列表和出片。
 */

type Menu = "direction" | "sound" | "transition" | null;

export interface NameCardProps {
  b: BoardView;
  busy: boolean;
  right?: ReactNode;
  onChoose: (i: number) => void;
  onMore: () => void;
  onSound: (s: Sound) => void;
  /** 镜头之间的转场 */
  onTransition: (t: string) => void;
  /** 换回之前那一版分镜 */
  onRestore: (k: number) => void;
}

/** one of the three menus open at a time; Esc and a press outside close it through the app's layer stack (src/web/ui/layers.ts) */
function useMenu(): [Menu, (m: Menu) => void, React.RefObject<HTMLDivElement | null>] {
  const [menu, setMenu] = useState<Menu>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayer(menu !== null, () => setMenu(null), box, { outside: true });
  return [menu, setMenu, box];
}

export function NameCard({ b, busy, right, onChoose, onMore, onSound, onTransition, onRestore }: NameCardProps) {
  const trans = transitionId(b);
  const [menu, setMenu, box] = useMenu();
  const d = b.chosen !== undefined ? b.directions[b.chosen] : undefined;
  const idea = ideaOf(b.chat.find((c) => c.who === "me")?.text ?? b.brief.topic);
  const colors = b.style?.colors;
  const pick = (i: number) => {
    setMenu(null);
    if (i === b.chosen) return;
    // 说清楚会丢掉什么再换；onChoose 带着「用户点过头」去换
    // the app's own confirm box (src/web/ui/ConfirmDialog.tsx), same words as before
    void askConfirm({ title: "换吗？", body: lossText(b.directions[i]!.name, switchLoss(b, Boolean(b.animating?.length) || b.running)), ok: "换", danger: true }).then((yes) => { if (yes) onChoose(i); });
  };
  return (
    <section className="sbv-name" aria-label="你的作品">
      <h1>{b.name}<small>{b.shots.length} 镜 · {b.film ? "" : "约 "}{secs(b.seconds)} · {b.brief.ratio}{b.versions.length > 0 && <> · <Versions b={b} busy={busy} onRestore={onRestore} /></>}</small></h1>
      <p className="idea">你的想法：「{idea}」</p>
      <div className="sbv-picks" ref={box}>
        {d && (
          <div className="pop-anchor">
            <button className={`sbv-pick ${menu === "direction" ? "open" : ""}`} aria-expanded={menu === "direction"} disabled={busy} onClick={() => setMenu(menu === "direction" ? null : "direction")} title="当初的 3 个方向都留着，点一下换">
              <small>方向</small><b>{d.name}</b><span className="chev" aria-hidden="true" />
            </button>
            {menu === "direction" && (
              <div className="menu sbv-menu" role="menu" aria-label="换方向">
                {b.directions.map((x, i) => (
                  <button key={i} role="menuitemradio" aria-checked={i === b.chosen} className={i === b.chosen ? "on" : ""} onClick={() => pick(i)}>
                    <span><b>{x.name}{i === b.chosen ? " · 正在用" : ""}</b><em>{x.oneLine}</em></span>
                  </button>
                ))}
                <button role="menuitem" onClick={() => { setMenu(null); onMore(); }}><span><b>换三个新的</b><em>之前的不再出；选之前分镜不变</em></span></button>
              </div>
            )}
          </div>
        )}
        {b.style && (
          <span className="sbv-pick static" title={`风格跟着方向：${b.style.world}`}>
            <small>风格</small><b>{b.style.name}</b>
            {colors && <span className="sw" aria-hidden="true"><i style={{ background: colors.bg }} /><i style={{ background: colors.main }} /><i style={{ background: colors.ink }} /></span>}
          </span>
        )}
        <div className="pop-anchor">
          <button className={`sbv-pick ${menu === "sound" ? "open" : ""}`} aria-expanded={menu === "sound"} disabled={busy} onClick={() => setMenu(menu === "sound" ? null : "sound")} title="只有音乐 + 旁白字幕，或音乐 + 本机免费配音">
            <small>声音</small><b>{SOUND_NAME[b.compose.sound]}</b>{b.music && <em>{b.music.bpm} 拍/分</em>}<span className="chev" aria-hidden="true" />
          </button>
          {menu === "sound" && (
            <div className="menu sbv-menu" role="menu" aria-label="换声音">
              {(["music", "voice"] as const).map((s) => (
                <button key={s} role="menuitemradio" aria-checked={b.compose.sound === s} className={b.compose.sound === s ? "on" : ""} onClick={() => { setMenu(null); if (s !== b.compose.sound) onSound(s); }}>
                  <span><b>{SOUND_NAME[s]}</b><em>{s === "music" ? "背景音乐和音效，旁白变成字幕（默认）" : "再加电脑自带的免费声音读旁白，音乐压低到人声下面"}</em></span>
                </button>
              ))}
            </div>
          )}
        </div>
        {/* the transition between shots (pieces put together are not smooth), next to the sound */}
        <div className="pop-anchor">
          <button className={`sbv-pick ${menu === "transition" ? "open" : ""}`} aria-expanded={menu === "transition"} disabled={busy} onClick={() => setMenu(menu === "transition" ? null : "transition")} title="镜头之间怎么接：半拍长，落在拍子上" data-testid="sbv-transition">
            <small>转场</small><b>{FILM_TRANSITIONS.find((t) => t.id === trans)?.name ?? "硬切"}</b><span className="chev" aria-hidden="true" />
          </button>
          {menu === "transition" && (
            <div className="menu sbv-menu" role="menu" aria-label="换转场">
              {FILM_TRANSITIONS.map((t) => (
                <button key={t.id} role="menuitemradio" aria-checked={trans === t.id} className={trans === t.id ? "on" : ""} onClick={() => { setMenu(null); if (t.id !== trans) onTransition(t.id); }}>
                  <span><b>{t.name}</b><em>{t.note}{b.film && t.id !== trans ? "；成片会重新导出，不重做画面" : ""}</em></span>
                </button>
              ))}
            </div>
          )}
        </div>
        <span className="spacer" />
        {right}
      </div>
    </section>
  );
}
