import "../../music/music.css";
/**
 * AI 卡片里的选中（也用主色）：选中和全应用一样用主色（.ui-pick / .ui-pick-row），
 * 紫色只标「AI 给的」（.ui-ai-made）。这一节用正式的类名摆出四处，样子全来自正式样式。
 */

function Cards() {
  return (
    <div className="gl-ai-cards">
      <div className="gl-ai-card">
        <small className="gl-ai-cap">对话里的选项卡 .choice</small>
        <div className="choices ui-ai-made live">
          <p className="choices-q">这条片子想要哪种节奏？</p>
          <div className="choices-list">
            <button className="choice ui-pick on"><b>快剪 · 推荐</b><span>每 2–3 秒一个画面，配鼓点</span></button>
            <button className="choice ui-pick"><b>娓娓道来</b><span>镜头长一点，留白多</span></button>
            <button className="choice ui-pick"><b>你来定</b><span>让 AI 看完素材再说</span></button>
          </div>
        </div>
      </div>
      <div className="gl-ai-card">
        <small className="gl-ai-cap">配乐风格 .style-chips</small>
        <div className="style-chips" role="radiogroup" aria-label="配乐风格">
          <button className="ui-pick on"><b>轻快电子</b><span>口播、科技</span></button>
          <button className="ui-pick"><b>温暖钢琴</b><span>故事、访谈</span></button>
          <button className="ui-pick"><b>城市律动</b><span>Vlog、街拍</span></button>
          <button className="ui-pick"><b>史诗管弦</b><span>开场、预告</span></button>
        </div>
      </div>
      <div className="gl-ai-card change-review">
        <small className="gl-ai-cap">改动对比的行 .cr-row</small>
        <ol className="cr-list ui-ai-made">
          <li><button className="cr-row ui-pick-row on"><span className="cr-num">1</span><span className="cr-text">删掉开头 0.8 秒的停顿<em className="cr-tag">原版已保留</em></span></button></li>
          <li><button className="cr-row ui-pick-row"><span className="cr-num">2</span><span className="cr-text">「嗯」「就是说」去掉三处</span></button></li>
          <li><button className="cr-row ui-pick-row"><span className="cr-num">3</span><span className="cr-text">结尾加关注引导<em className="cr-tag back">已用回原来的</em></span></button></li>
        </ol>
      </div>
      <div className="gl-ai-card">
        <small className="gl-ai-cap">AI 音乐的几首 .music-take</small>
        <div className="music-pick ui-ai-made">
          <div className="audio-row music-take ui-pick-row active">
            <span className="audio-play" aria-hidden="true">▶</span>
            <span><span className="audio-name">轻快电子 · 第 1 首<span className="music-take-on ui-pick-tag">正在用</span></span><small className="gl-ai-meta">0:32 · 118 BPM</small></span>
          </div>
          <div className="audio-row music-take ui-pick-row">
            <span className="audio-play" aria-hidden="true">▶</span>
            <span><span className="audio-name">轻快电子 · 第 2 首</span><small className="gl-ai-meta">0:30 · 122 BPM</small></span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AiSelectSection() {
  return (
    <section className="gl-sec" data-testid="gl-ai-select">
      <h2>AI 卡片里的选中：主色表示选中，紫色只标「AI 给的」</h2>
      <Cards />
    </section>
  );
}
