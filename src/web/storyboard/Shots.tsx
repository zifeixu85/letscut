import { useCallback, useState } from "react";
import { isLanding, isTurn, type Shot } from "../../core/storyboard/model.ts";
import { sbApi, type BoardView } from "./api.ts";
import { faceOf } from "./face.ts";
import { aspectOf, errText, madeAsset, pad, secs, ShotFace, StripView, toast } from "./ui.tsx";
import { Spinner } from "../ui/StepBar.tsx";

/**
 * 分镜表：情绪条（每镜的强度画成一条线，标出开头、出意外和揭晓答案的那两镜），下面是镜头。镜头默认是列表：画面、画面上的字、
 * 旁白、画面说明、时长一行摆全，有效信息一眼看完，旁白点一下就改；卡片一镜一张大图一句话，要看画面时切过去。
 * 两种样子说的事一样多：画面角上的状态、在做到哪、做好一镜亮一镜、加一镜。做法、音效、自查都不铺在表上，点开一镜才看。
 * 用大白话（太有深意、AI 味太重）：不写「反差」「落点」「钩子」这些编剧的词。
 */

/** 镜头区的样子。用户切过就记在这台电脑上，下次打开还是那样 */
export type ShotsLook = "list" | "cards";
const LOOK_KEY = "aicut.storyboard.shots";
const keptLook = (): ShotsLook => {
  try { return localStorage.getItem(LOOK_KEY) === "cards" ? "cards" : "list"; } catch { return "list"; /* storage blocked (private window): the default */ }
};
export function useShotsLook(): [ShotsLook, (look: ShotsLook) => void] {
  const [look, setLook] = useState<ShotsLook>(keptLook);
  const change = useCallback((next: ShotsLook) => {
    setLook(next);
    try { localStorage.setItem(LOOK_KEY, next); } catch { /* storage blocked: the choice holds until the page is closed */ }
  }, []);
  return [look, change];
}

interface Tag { cls: string; text: string }

/** 画面右上角的状态（卡片和列表一样）：只在动画做过的镜头上、有事时出现（还没做动画的镜头不用它，画面下面那条已经说了） */
function tagOf(b: BoardView, s: Shot, making: boolean): Tag | null {
  if (!madeAsset(s)) return null;
  if (s.clip.status === "working") return { cls: "run", text: "正在做" };
  if (s.clip.status === "failed") return { cls: "bad", text: "没做成" };
  if (making && (s.clip.status === "none" || s.stale.includes("clip"))) return { cls: "wait", text: "排队" };
  if (b.film && s.stale.includes("clip")) return { cls: "warn", text: "要重做" };
  return null;
}

const markOf = (s: Shot): string | null => (isTurn(s) ? "出意外" : isLanding(s) ? "揭晓答案" : null);

const TagView = ({ tag }: { tag: Tag }) => <span className={`sbv-tag ${tag.cls}`}>{tag.cls === "run" && <Spinner />}{tag.text}</span>;

/** 生成成品时这一镜的动画做好了：亮起来（做好一镜亮一镜） */
const litOf = (s: Shot, making: boolean): boolean => making && s.clip.status === "ok" && !s.stale.includes("clip");

/** 点一镜的画面：点开看大图、改旁白 */
const openTip = (i: number): string => `第 ${i + 1} 镜：点开看大图、改旁白`;

/** 在最后加一镜：只往左边对话里填一句，生成成品时不能加 */
function AddShot({ className, making, onAdd }: { className: string; making: boolean; onAdd: () => void }) {
  return <button className={className} onClick={onAdd} disabled={making} title="在最后加一镜：在左边对话里说这一镜讲什么" data-testid="sbv-add"><span aria-hidden="true">+</span>加一镜</button>;
}

/** 情绪条：横轴按每镜长度，竖轴是强度；标出开头、出意外、揭晓答案 */
export function Curve({ b, selected, onSelect }: { b: BoardView; selected?: string; onSelect: (id: string) => void }) {
  const total = b.shots.reduce((t, s) => t + s.seconds, 0) || 1;
  let t = 0;
  const pts = b.shots.map((s) => {
    const x = ((t + s.seconds / 2) / total) * 1000;
    t += s.seconds;
    return { x, y: 30 - (s.energy ?? 0.5) * 26, s };
  });
  const path = pts.length ? `M0,${pts[0]!.y} ${pts.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} L1000,${pts.at(-1)!.y}` : "";
  const turn = pts.find((p) => isTurn(p.s));
  const land = pts.find((p) => isLanding(p.s));
  return (
    <div className="sbv-curve" aria-label="情绪条：每镜的强度，标出哪一镜出意外、哪一镜揭晓答案">
      {pts[0] && <span className="lab l0">开头</span>}
      {turn && <span className="lab" style={{ left: `${turn.x / 10}%` }}>出意外</span>}
      {land && <span className="lab r0">揭晓答案</span>}
      <svg viewBox="0 0 1000 34" preserveAspectRatio="none" aria-hidden="true">
        <path d={path} fill="none" stroke="var(--accent)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <div className="segs">
        {b.shots.map((s, i) => (
          <button key={s.id} className={`${markOf(s) ? "key" : ""} ${selected === s.id ? "sel" : ""}`} style={{ flex: `${Math.max(1, Math.round(s.seconds * 10))} 1 0` }}
            title={`第 ${i + 1} 镜${markOf(s) ? ` · ${markOf(s)}` : ""} · ${secs(s.seconds)}`} onClick={() => onSelect(s.id)}>{pad(i + 1)}</button>
        ))}
      </div>
    </div>
  );
}

export function Cards({ b, selected, making, onOpen, onAdd }: { b: BoardView; selected?: string; making: boolean; onOpen: (id: string) => void; onAdd: () => void }) {
  const aspect = aspectOf(b.brief.ratio);
  return (
    <section className={`sbv-grid ${b.brief.ratio === "9:16" ? "tall" : ""}`} aria-label="镜头">
      {b.shots.map((s, i) => {
        const tag = tagOf(b, s, making);
        const mark = markOf(s);
        const face = faceOf(b, s);
        return (
          <button key={s.id} className={`sbv-card ${selected === s.id ? "sel" : ""} ${litOf(s, making) ? "lit" : ""}`} onClick={() => onOpen(s.id)} title={openTip(i)} data-testid={`sbv-shot-${i + 1}`}>
            <ShotFace board={b} shot={s} aspect={aspect} face={{ ...face, dim: face.dim || tag?.cls === "wait" }}>
              <span className="sbv-no">{pad(i + 1)}</span>
              {tag && <TagView tag={tag} />}
              <span className="sbv-dur">{secs(s.seconds)}</span>
            </ShotFace>
            <span className="body">
              {mark && <span className="sbv-mark">{mark}</span>}
              <span className="vo">{s.narration}</span>
            </span>
          </button>
        );
      })}
      <AddShot className="sbv-card add" making={making} onAdd={onAdd} />
    </section>
  );
}

/**
 * 列表：一镜一行，旁白点一下格子就能改（离开时存）。画面缩略图窄，图上那条进度的字放不下，挪到图下面；
 * 竖屏的缩略图收窄，一行不比横屏的高多少。
 */
export function List({ b, selected, locked, making, onOpen, onAdd, reload }: { b: BoardView; selected?: string; locked: boolean; making: boolean; onOpen: (id: string) => void; onAdd: () => void; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const save = async (s: Shot) => {
    setEditing(null);
    if (draft.trim() === s.narration.trim()) return;
    try { await sbApi.shot(b.projectId, s.id, { narration: draft.trim() }); await reload(); } catch (e) { toast(errText(e), "error"); }
  };
  const edit = (s: Shot) => { if (!locked) { setEditing(s.id); setDraft(s.narration); } };
  const aspect = aspectOf(b.brief.ratio);
  return (
    <div className="sbv-list">
      <table>
        <colgroup><col style={{ width: 56 }} /><col style={{ width: 150 }} /><col style={{ width: 150 }} /><col /><col /><col style={{ width: 72 }} /></colgroup>
        <thead><tr><th>镜</th><th>画面</th><th>画面上的字</th><th>旁白</th><th>画面说明</th><th>时长</th></tr></thead>
        <tbody>
          {b.shots.map((s, i) => {
            const mark = markOf(s);
            const tag = tagOf(b, s, making);
            const { strip, ...face } = faceOf(b, s);
            return (
              <tr key={s.id} className={`${selected === s.id ? "sel" : ""} ${litOf(s, making) ? "lit" : ""}`} data-testid={`sbv-shot-${i + 1}`}>
                <td><button className="btn sm ghost mono" onClick={() => onOpen(s.id)} title="点开这一镜">{pad(i + 1)}</button>{mark && <div className="sbv-mark" style={{ marginTop: 6 }}>{mark}</div>}</td>
                <td>
                  <button className="sbv-pic" onClick={() => onOpen(s.id)} title={openTip(i)} aria-label={openTip(i)}>
                    <ShotFace board={b} shot={s} aspect={aspect} face={{ ...face, dim: face.dim || tag?.cls === "wait" }}>{tag && <TagView tag={tag} />}</ShotFace>
                  </button>
                  {strip && <StripView strip={strip} below />}
                </td>
                <td className="t2">{s.lines.join(" / ")}</td>
                <td>
                  {editing === s.id
                    ? <textarea autoFocus aria-label={`第 ${i + 1} 镜旁白`} value={draft} maxLength={400} onChange={(e) => setDraft(e.target.value)} onBlur={() => void save(s)}
                        onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void save(s); } }} />
                    : <span role="button" tabIndex={0} className={locked ? "" : "editable"} title={locked ? "" : "点一下直接改"} onClick={() => edit(s)} onKeyDown={(e) => { if (e.key === "Enter") edit(s); }}>{s.narration}</span>}
                </td>
                <td className="t2">{s.picture}</td>
                <td className="mono t2">{secs(s.seconds)}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot><tr><td colSpan={6}><AddShot className="sbv-add-row" making={making} onAdd={onAdd} /></td></tr></tfoot>
      </table>
    </div>
  );
}
