import { readFile } from 'node:fs/promises';

export async function stageDocument(config) {
  const runtime = await readFile(new URL('./stage-runtime.js', import.meta.url), 'utf8');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>共享取景台</title>
<style>
  :root{color-scheme:dark;font:18px 'Microsoft YaHei',sans-serif;background:#10201f;color:#edf4e9}
  *{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;height:100vh;overflow:hidden}
  #stage{width:100%;height:100%;position:relative;display:flex;flex-direction:column}
  header,footer,#controls{display:flex;align-items:center;gap:16px}header{height:54px;margin-bottom:13px}
  header span{margin-left:auto;color:#bbd2c3;font-size:16px;font-variant-numeric:tabular-nums}
  button,input{font:inherit}button{border:1px solid #68877b;background:#142824;color:#edf4e9;padding:9px 15px;cursor:pointer;white-space:nowrap}
  button[aria-current],button[aria-pressed=true]{color:#182b25;background:#d9edb8;border-color:#d9edb8}
  button:hover{border-color:#d9edb8}button:focus-visible,input:focus-visible,#crop:focus-visible{outline:3px solid #fff1ad;outline-offset:-3px}
  button:disabled{cursor:default;opacity:.4}
  .frame{position:relative;overflow:hidden;aspect-ratio:2/1;border:1px solid #57776a;background:#162d2b;isolation:isolate}
  canvas{display:block;width:100%;height:100%}#finder{position:absolute;inset:0;touch-action:none;cursor:crosshair}
  #crop{position:absolute;width:26%;height:29%;border:1px solid #fff4ce;transform:translate(-50%,-50%);pointer-events:none;box-shadow:0 0 0 1px #16342a inset}
  #crop::before,#crop::after{content:"";position:absolute;inset:-1px;border:2px solid #fff4ce;clip-path:polygon(0 0,13% 0,13% 2%,1% 2%,1% 16%,0 16%,0 0,100% 0,100% 16%,99% 16%,99% 2%,87% 2%,87% 0)}
  #crop::after{transform:rotate(180deg)}#finder:focus-visible{outline:3px solid #fff1ad;outline-offset:-3px}
  #controls{min-height:61px;gap:13px;margin-top:7px}#compare{display:flex;gap:12px;align-items:center;flex:1}
  #compare input{accent-color:#d9edb8;flex:1;min-width:150px}#timeline{display:flex;gap:9px}
  #capture{margin-left:auto;color:#182b25;background:#d9edb8;border-color:#d9edb8;font-weight:700}
  footer{color:#bed1c5;font-size:16px;min-height:43px;border-top:1px solid #416259;justify-content:space-between}
  #archive{position:absolute;inset:0;background:#e4e3cf;color:#253228;padding:38px 34px;overflow:auto}
  #archive h2{font:700 26px 'Microsoft YaHei',sans-serif;margin:0 0 23px}#archive p{margin:0;color:#465a4c}
  #cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:15px}
  #cards button{display:flex;align-items:center;flex-direction:column;gap:8px;background:#f2efdb;color:#26342a;border:1px solid #a3ab91;white-space:normal;padding:9px;text-align:left}
  #cards button:hover{border-color:#2f5843}#cards canvas{width:100%;height:88px;object-fit:cover}#cards small{color:#44614d}
  #fold{position:absolute;inset:0;z-index:10;pointer-events:none;transform-origin:right;box-shadow:inset 18px 0 60px #674f2e55;
    background:repeating-linear-gradient(0deg,#b9af872b 0 1px,transparent 1px 3px),linear-gradient(94deg,#786334 0%,#cfbf91 8%,#f5edce 17%,#f1e7c8 84%,#c6b684 100%);border:1px solid #c8b889}
  #fold::before{content:"";position:absolute;left:15px;top:0;bottom:0;width:4px;background:#fdf3cc;box-shadow:12px 0 43px #342b1e}
</style>
</head>
<body>
<section id="stage" aria-label="共享取景台">
  <header aria-label="场景导航">
    <button data-section="compare">同刻对照</button>
    <button data-section="timeline">时刻索引</button>
    <button data-section="archive">证据回访</button>
    <span id="clock"></span>
  </header>
  <div class="frame">
    <canvas id="image" width="940" height="470" aria-label="两视角示意画面"></canvas>
    <div id="finder" tabindex="0" aria-label="取景框，拖动或用方向键移动"><span id="crop"></span></div>
    <section id="archive" hidden>
      <h2>本次观察的裁片</h2><p id="empty">回到观察窗，先留下一个能支持你判断的位置。</p>
      <div id="cards"></div>
    </section>
    <div id="fold" hidden aria-hidden="true"></div>
  </div>
  <div id="controls">
    <div id="compare"><button data-endpoint="inside">窗内</button>
      <input type="range" id="view" min="0" max="100" value="0" aria-label="窗内到窗外的连续取景">
      <button data-endpoint="outside">窗外</button>
    </div>
    <div id="timeline" hidden></div>
    <button id="capture">留下裁片 ＋</button>
  </div>
  <footer><span id="status" role="status">拖动白框选择取景范围。</span><span>角度与时刻为示意</span></footer>
</section>
<script>const chapters = ${JSON.stringify(config).replaceAll('<', '\\u003c')};</script>
<script>${runtime}</script>
</body></html>`;
}
