import { useEffect, useRef, useState, type FormEvent } from "react";
import { PLUGIN_NOTICE } from "../../core/sound/online.ts";
import { I } from "../components/icons.tsx";
import { stopAudio, toggleAudio, useAudioPreview } from "../components/MediaPreview.tsx";
import { State } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { errText, tc } from "../lib/format.ts";
import { useEditor } from "../lib/store.ts";
import { onlineApi, type OnlineResult, type OnlineSearchResult } from "./onlineApi.ts";
import "./online.css";

/**
 * The 在线 tab of the music and sound panel: the third-party plugin's search. Results are ranked by what listeners
 * left behind; they stream from the source and only a sound someone adds is downloaded, into this project.
 */

const QUICK = ["嗖", "叮", "冲击", "快门", "翻页", "打字", "雨声", "掌声", "街道"];

function Row({ s, onAdd }: { s: OnlineResult; onAdd: (s: OnlineResult) => Promise<void> }) {
  const playhead = useEditor((x) => x.playhead);
  const id = `online:${s.key}`;
  const { playing, loading, progress } = useAudioPreview(id);
  const [fetching, setFetching] = useState(false);
  const [adding, setAdding] = useState(false);
  const toast = useEditor((x) => x.toast);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const play = async () => {
    if (s.preview || playing) { toggleAudio(id, s.preview ?? ""); return; }
    setFetching(true);
    try {
      const { dataUrl } = await onlineApi.preview(s.key);
      // the row may be gone by now: a sound nobody can stop must not start
      if (here.current) toggleAudio(id, dataUrl);
    } catch (e) {
      toast({ tone: "error", text: errText(e) });
    } finally {
      if (here.current) setFetching(false);
    }
  };

  const add = async () => {
    setAdding(true);
    try { await onAdd(s); } finally { setAdding(false); }
  };

  const seconds = s.seconds !== undefined ? `${s.seconds < 10 ? s.seconds.toFixed(1) : Math.round(s.seconds)} 秒` : "";
  return (
    <div className={`audio-row online-row ${playing ? "playing" : ""}`}>
      <button className="audio-play" disabled={fetching} onClick={() => void play()} aria-label={playing ? `停止试听「${s.title}」` : `试听「${s.title}」`} title={playing ? "停止试听" : "试听（从来源网站播放，不下载）"}>
        {loading || fetching ? <i className="spin" /> : playing ? <I.stop size={11} /> : <I.play size={12} />}
      </button>
      <span className="audio-main">
        <span className="audio-name" title={s.uploaderSays ? `${s.title}\n上传者写的：${s.uploaderSays}` : s.title}>{s.title}</span>
        <span className="online-stats" title="听过的人留下的数据，排名按这些算">{s.popularity}</span>
        <span className="online-from">
          <span className={`online-lic ${s.needsCredit ? "credit" : ""}`} title={s.needsCredit ? "可商用，但成片要写上作者和来源" : "这个授权不要求署名"}>{s.needsCredit ? `${s.license} 要署名` : s.license}</span>
          <a href={s.page} target="_blank" rel="noreferrer" title={`在 ${s.source} 打开这个声音`}>{s.source}</a>
          {seconds && <span>{seconds}</span>}
        </span>
        {playing && <span className="online-progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />}
      </span>
      <span className="audio-actions">
        <button className="btn sm" disabled={adding} onClick={() => void add()} title={`下载这一个声音到本项目，放到播放头 ${tc(playhead)}`}>{adding ? "下载中" : "添加"}</button>
      </span>
    </div>
  );
}

function PersonCard({ url, onPicked }: { url: string; onPicked: () => void }) {
  return (
    <div className="online-person">
      <b>Pixabay 要你自己进去看</b>
      <p className="muted small">它的音效页有真人校验，程序进不去。打开后能看到喜欢数和下载数，下载好再收进项目。</p>
      <div className="online-person-actions">
        <a className="btn sm" href={url} target="_blank" rel="noreferrer" title="用浏览器打开 Pixabay 的搜索结果">打开 Pixabay</a>
        <button className="btn sm ghost" onClick={onPicked} title="选择刚下载的文件，放到播放头，并记下来源">收进项目</button>
      </div>
    </div>
  );
}

export function OnlineSounds() {
  const project = useEditor((s) => s.project)!;
  const playhead = useEditor((s) => s.playhead);
  const toast = useEditor((s) => s.toast);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OnlineSearchResult | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    onlineApi.status().then((s) => setEnabled(s.enabled)).catch(() => setEnabled(false));
    return () => stopAudio();
  }, []);

  const turnOn = async () => {
    try { setEnabled((await onlineApi.setEnabled(true)).enabled); }
    catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  /** the switch may have changed in 设置 while this tab stayed open */
  const recheck = () => { onlineApi.status().then((s) => setEnabled(s.enabled)).catch(() => undefined); };

  const search = async (term: string) => {
    if (!term.trim()) return;
    setQ(term);
    setBusy(true);
    setFailed(null);
    stopAudio();
    try {
      const r = await onlineApi.search(term);
      if (r.off) { setResult(null); setFailed(r.message ?? "在线音效现在不能用"); }
      else setResult(r);
    } catch (e) {
      setResult(null);
      setFailed(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const added = (credit: boolean) => toast({ tone: "ok", text: credit ? "已放到播放头。这个声音要署名，成片里要写上作者和来源" : "已放到播放头" });

  const add = async (s: OnlineResult) => {
    try { added(Boolean((await onlineApi.add(project.id, s.key, playhead / 1e6)).needsCredit)); }
    catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const collect = async () => {
    try {
      const r = await api.pick("files", "选择从 Pixabay 下载的声音");
      for (const path of r.paths) await onlineApi.addDownloaded(project.id, path, playhead / 1e6);
      if (r.paths.length) added(false);
    } catch (e) { toast({ tone: "error", text: errText(e) }); }
  };

  const submit = (e: FormEvent) => { e.preventDefault(); void search(q); };

  if (enabled === null) return <div className="lib-skeleton" aria-label="正在载入在线音效">{[0, 1, 2].map((i) => <i key={i} />)}</div>;
  if (!enabled) {
    return (
      <State icon={<I.search size={20} />} title="在线音效（第三方插件）" actions={<button className="btn sm" onClick={() => void turnOn()}>我知道了，打开</button>}>
        {PLUGIN_NOTICE}
      </State>
    );
  }

  return (
    <div className="online-panel">
      <form className="online-search" onSubmit={submit}>
        <label className="search" title="中文常用词会自动换成英文，其他词用英文搜结果更多"><I.search size={13} /><input aria-label="搜索在线音效" placeholder="搜真实录音，如 whoosh、快门" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="btn sm" disabled={busy || !q.trim()}>{busy ? "搜索中" : "搜索"}</button>
      </form>
      {busy ? (
        <div className="lib-skeleton" aria-label="正在搜索">{[0, 1, 2, 3].map((i) => <i key={i} />)}</div>
      ) : failed ? (
        <State tone="error" icon={<I.close size={18} />} title="搜索没有完成" actions={<button className="btn sm" onClick={() => { recheck(); void search(q); }}>重试</button>}>{failed}</State>
      ) : !result ? (
        <div className="online-start">
          <p className="muted small">搜索 Freesound、Mixkit、Kenney 的真实录音，按下载、评分和评论排序。</p>
          <div className="online-chips">{QUICK.map((w) => <button key={w} className="chip" onClick={() => void search(w)} title={`搜索「${w}」`}>{w}</button>)}</div>
        </div>
      ) : (
        <div className="online-results">
          {result.sounds.length === 0 && <State icon={<I.music size={20} />} title={`没有找到「${q}」`}>换个词试试，英文词结果更多。</State>}
          {result.sounds.map((s) => <Row key={s.key} s={s} onAdd={add} />)}
          {result.problems.map((p) => <p key={p.source} className="online-problem small" role="status">{p.source}：{p.message}</p>)}
          {result.person.map((p) => <PersonCard key={p.source} url={p.url} onPicked={() => void collect()} />)}
        </div>
      )}
      <p className="online-foot muted" title={PLUGIN_NOTICE}>第三方插件 · 声音来自各网站，授权以它们为准</p>
    </div>
  );
}
