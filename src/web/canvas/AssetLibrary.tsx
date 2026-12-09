import { useCallback, useEffect, useMemo, useState } from "react";
import { FOLDER_KEY, FOLDERS, type Folder } from "../../core/canvas/anchors.ts";
import { t } from "../../core/i18n/index.ts";
import { I } from "../components/icons.tsx";
import { mediaUrl } from "../lib/api.ts";
import { useEditor } from "../lib/store.ts";
import { ANCHOR_DRAG, assetsApi, folderName, useAssetsOpen, type AssetsView } from "./assetsApi.ts";
import "./canvas.css";

/**
 * 资产库（设计稿第 12 版，照 TapNow 的 Library）：编辑页这一层的抽屉，时间线、分镜、画布三种看法都由顶栏「资产」打开，从右边出来。上面切「本片 / 我的资产」，一个搜索框；
 * 下面是人物、场景、物品、风格、品牌五个文件夹，一条资产展开是它的几张图。
 * 拖到画布上放一张主图、拖进生成栏当参考，只在画布看法里有（canDrag）；看、搜、钉住、存进我的资产三种看法都能做。品牌只读，改在设置 › 品牌事实。
 */

type Own = AssetsView["own"][number];
type Mine = AssetsView["mine"][number];

function Thumb({ pid, own, mine }: { pid: string; own?: Own; mine?: Mine }) {
  const src = own?.refAssetIds[0] ? mediaUrl(pid, own.refAssetIds[0]) : mine?.files[0] ? assetsApi.mineFile(mine.files[0]) : null;
  return <span className="cnv-lib-thumb">{src ? <img src={src} alt="" /> : <I.sparkle size={14} />}</span>;
}

export function AssetLibrary({ pid, canDrag }: { pid: string; canDrag: boolean }) {
  const open = useAssetsOpen((s) => s.open);
  const setOpen = useAssetsOpen((s) => s.set);
  const toast = useEditor((s) => s.toast);
  const version = useEditor((s) => s.project?.version);
  const [tab, setTab] = useState<"own" | "mine">("own");
  const [q, setQ] = useState("");
  const [view, setView] = useState<AssetsView | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(() => { void assetsApi.list(pid).then(setView).catch((e: Error) => toast({ tone: "error", text: e.message })); }, [pid, toast]);
  // the project changed (an asset saved, an undo): read again
  useEffect(() => { if (open) load(); }, [open, load, version]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest?.(".cnv-gen")) setOpen(false); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  // a click outside closes the library, except clicks that work with it: the generate bar (drop an asset in),
  // its own button, a menu or a dialog it opened
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t?.closest || t.closest('.cnv-lib, .cnv-gen, .ctx-menu, [role="dialog"], .modal-scrim, [data-testid="assets-button"]')) return;
      setOpen(false);
    };
    addEventListener("pointerdown", onDown, true);
    return () => removeEventListener("pointerdown", onDown, true);
  }, [open, setOpen]);

  const act = (p: Promise<unknown>, ok?: string) => { void p.then(() => { if (ok) toast({ tone: "ok", text: ok }); load(); }, (e: Error) => toast({ tone: "error", text: e.message })); };

  const rows = useMemo(() => {
    const words = q.trim().toLowerCase();
    const hit = (s: { name: string; look: string; kind: string }) => !words || `${s.name} ${s.look} ${s.kind}`.toLowerCase().includes(words);
    const list = tab === "own" ? (view?.own ?? []).filter(hit) : (view?.mine ?? []).filter(hit);
    return FOLDERS.map((f) => ({ folder: f, items: list.filter((a) => a.folder === f) }));
  }, [view, tab, q]);

  if (!open) return null;
  const countOwn = view?.own.length ?? 0;
  const countMine = view?.mine.length ?? 0;
  const toggle = (f: string) => setShut((s) => { const n = new Set(s); if (n.has(f)) n.delete(f); else n.add(f); return n; });

  return (
    <aside className="cnv-lib" aria-label={t("canvas.library")} onKeyDown={(e) => { e.stopPropagation(); if (e.key !== "Escape") return; if (q && (e.target as HTMLElement).tagName === "INPUT") setQ(""); else setOpen(false); }}>
      <div className="cnv-lib-head">
        <b>{t("canvas.library")}</b>
        <span className="spacer" />
        <button type="button" className="icon-btn ghost" aria-label={t("canvas.libraryClose")} title={t("canvas.libraryCloseTip")} onClick={() => setOpen(false)}><I.close size={14} /></button>
      </div>
      <div className="seg cnv-lib-tabs" role="tablist" aria-label={t("canvas.scope")}>
        <button type="button" role="tab" aria-selected={tab === "own"} className={tab === "own" ? "on" : ""} onClick={() => setTab("own")}>{t("canvas.thisFilm", { n: countOwn })}</button>
        <button type="button" role="tab" aria-selected={tab === "mine"} className={tab === "mine" ? "on" : ""} onClick={() => setTab("mine")}>{t("canvas.myAssetsN", { n: countMine })}</button>
      </div>
      <label className="cnv-lib-search"><I.search size={14} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("canvas.searchAssets")} aria-label={t("canvas.searchAssets")} /></label>
      <div className="cnv-lib-body">
        {!view && <p className="cnv-dim cnv-lib-empty">{t("canvas.loading")}</p>}
        {view && rows.every((r) => !r.items.length) && !(tab === "own" && view.brand) && (
          <p className="cnv-dim cnv-lib-empty">{tab === "own" ? t("canvas.noOwnAssets") : t("canvas.noMyAssets")}</p>
        )}
        {rows.map(({ folder, items }) => {
          const brand = FOLDER_KEY[folder] === "brand" && tab === "own" ? view?.brand : null;
          if (!items.length && !brand) return null;
          const closed = shut.has(folder);
          return (
            <section key={folder} className="cnv-lib-folder">
              <button type="button" className="cnv-lib-fold" aria-expanded={!closed} onClick={() => toggle(folder)}>
                <I.back size={12} className={closed ? "shut" : ""} /><I.folder size={14} /><b>{folderName(folder)}</b><span className="cnv-dim">{items.length + (brand ? 1 : 0)}</span>
              </button>
              {!closed && brand && (
                <div className="cnv-lib-row" title={t("canvas.brandFacts")}>
                  <span className="cnv-lib-swatch">{brand.colors.slice(0, 4).map((c) => <i key={c} style={{ background: c }} />)}</span>
                  <span className="cnv-lib-name"><b data-user-content>{brand.name ?? t("canvas.folder.brand")}</b><span className="cnv-dim">{[brand.logos ? t("canvas.brand.logos", { n: brand.logos }) : "", brand.colors.length ? t("canvas.brand.colors", { n: brand.colors.length }) : "", brand.fonts.length ? t("canvas.brand.fonts", { n: brand.fonts.length }) : ""].filter(Boolean).join(" · ")}</span></span>
                </div>
              )}
              {!closed && items.map((a) => {
                const own = tab === "own" ? (a as Own) : undefined;
                const mine = tab === "mine" ? (a as Mine) : undefined;
                const pics = own ? own.refAssetIds : mine?.files ?? [];
                return (
                  <div key={a.id} className="cnv-lib-item">
                    <div
                      className="cnv-lib-row"
                      draggable={Boolean(own) && canDrag}
                      onDragStart={(e) => { if (own && canDrag) { e.dataTransfer.setData(ANCHOR_DRAG, own.id); e.dataTransfer.effectAllowed = "copy"; } }}
                      title={own ? (canDrag ? t("canvas.dragAsset") : t("canvas.dragInCanvasView")) : t("canvas.useFirst")}
                    >
                      <button type="button" className="cnv-lib-caret" aria-label={expanded === a.id ? t("canvas.collapse") : t("canvas.expandPictures")} aria-expanded={expanded === a.id} onClick={() => setExpanded(expanded === a.id ? null : a.id)} disabled={pics.length < 2}>
                        <I.back size={11} className={expanded === a.id ? "" : "shut"} />
                      </button>
                      <Thumb pid={pid} own={own} mine={mine} />
                      <span className="cnv-lib-name">
                        <b><span data-user-content>{a.name}</span>{own?.pinned && <span className="cnv-pin" title={t("canvas.pinnedTip")}><I.target size={12} /></span>}</b>
                        <span className="cnv-dim">{own?.newer ? t("canvas.newerMine", { v: own.newer }) : a.look || folderName(a.kind as Folder)}</span>
                      </span>
                      <span className="cnv-lib-acts">
                        {own && <button type="button" onClick={() => act(assetsApi.update(pid, own.id, { pinned: !own.pinned }))} title={own.pinned ? t("canvas.unpin") : t("canvas.pinTip")}>{own.pinned ? t("canvas.unpin") : t("canvas.pin")}</button>}
                        {own?.newer && own.mine && <button type="button" onClick={() => act(assetsApi.useMine(pid, own.mine!.id), t("canvas.updated", { name: own.name }))}>{t("canvas.update")}</button>}
                        {own && !own.mine && <button type="button" onClick={() => act(assetsApi.toMine(pid, own.id), t("canvas.toMineDone", { name: own.name }))} title={t("canvas.toMineTip")}>{t("canvas.toMine")}</button>}
                        {own && <button type="button" className="danger" onClick={() => act(assetsApi.remove(pid, own.id))} title={t("canvas.removeAssetTip")}>{t("canvas.removeAsset")}</button>}
                        {mine && <button type="button" onClick={() => act(assetsApi.useMine(pid, mine.id), t("canvas.usedHere", { name: mine.name }))}>{t("canvas.useHere")}</button>}
                      </span>
                    </div>
                    {expanded === a.id && pics.length > 1 && (
                      <div className="cnv-lib-pics">
                        {pics.map((p) => <img key={p} src={own ? mediaUrl(pid, p) : assetsApi.mineFile(p)} alt="" />)}
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
      <p className="cnv-lib-foot cnv-dim">{canDrag ? t("canvas.libraryFootDrag") : t("canvas.libraryFootView")}{t("canvas.libraryFootPin")}</p>
    </aside>
  );
}

/** 顶栏上的「资产」按钮（编辑页在画布看法时放进 TopBar 的 extra） */
export function AssetsButton() {
  const open = useAssetsOpen((s) => s.open);
  const toggle = useAssetsOpen((s) => s.toggle);
  return (
    <button type="button" className={`btn ghost sm${open ? " on" : ""}`} aria-pressed={open} title={t("canvas.assetsButtonTip")} onClick={toggle} data-testid="assets-button">
      <I.layout size={14} />{t("canvas.assetsButton")}
    </button>
  );
}
