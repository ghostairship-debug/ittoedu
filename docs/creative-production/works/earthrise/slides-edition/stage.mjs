import { readFile } from 'node:fs/promises';
import path from 'node:path';

const roll = path.resolve(import.meta.dirname, '../roll');
const read = (folder, file) => readFile(path.join(folder, file), 'utf8');

function replace(source, before, after) {
  if (!source.includes(before)) throw new Error('Shared Earthrise program changed at: ' + before);
  return source.replace(before, after);
}

export async function stageDocument(sceneIds, sceneStates = {}) {
  const [page, style, runtime, paper, stageStyle, director] = await Promise.all([
    read(roll, 'index.html'), read(roll, 'style.css'), read(roll, 'experience.js'), read(roll, 'paper.js'),
    read(import.meta.dirname, 'stage.css'), read(import.meta.dirname, 'director.js')
  ]);
  // Reuse the public work's evidence state, historical frame table, actual assets and paper renderer.
  // The one supplied adapter assigns actual Slide navigation to its persistent camera.
  const markup = /<body>([\s\S]*)<\/body>/.exec(page)[1];
  const articleControls = /<div class="article-actions">[\s\S]*?<\/div>\s*<aside class="transcript"[\s\S]*?<\/aside>/.exec(markup)[0];
  const credits = /<button class="sources-trigger"[\s\S]*?<\/button>/.exec(markup)[0];
  let body = replace(markup, articleControls, '');
  body = replace(body, credits, '');
  body = replace(body, '</figcaption>', '</figcaption><div class="stage-toolbar">' + articleControls + credits + '</div>');
  body = replace(body, '<div class="archive-panel" id="archive-panel" hidden>', 
    '<div data-plate id="motion-lid" hidden aria-hidden="true"><i></i><i></i></div>'
    + '<div data-plate id="motion-edge" hidden aria-hidden="true"></div>'
    + '<canvas data-plate id="motion-paper" hidden aria-hidden="true"></canvas>'
    + '<div id="motion-ticket" hidden aria-hidden="true"><canvas width="550" height="334" hidden></canvas>'
    + '<img src="media/recon-exterior-3541.jpg" alt=""></div>'
    + '<div class="archive-panel" id="archive-panel" hidden>');
  body = replace(body, 'class="camera" id="camera"', 'class="camera" id="camera" data-earth-motion="idle" data-earth-phase="rest"');
  let program = replace(runtime, 'function setSection(next, { focus = true, restore = null } = {}) {',
    'function setSection(next, options) { return window.EarthSlides?.go(next, options); }\n'
    + '  function paintSection(next, { focus = false, restore = null, direct = false } = {}) {');
  program = replace(program, "const peelIntoArchive = next === 'archive' && previous !== 'archive' && !reduce.matches;",
    "const peelIntoArchive = next === 'archive' && previous !== 'archive' && !reduce.matches && !direct;");
  program = replace(program, 'void exposeColor();', 'void exposeColor(direct);');
  program = replace(program, 'async function exposeColor() {', 'async function exposeColor(immediate = false) {');
  program = replace(program, "if (!reduce.matches) {\n      shutter.style.background = '#050605';",
    "if (!reduce.matches && !immediate) {\n      shutter.style.background = '#050605';");
  program = replace(program, 'if (reduce.matches) return;\n    const clear = await animate(shutter,',
    'if (reduce.matches || immediate) return;\n    const clear = await animate(shutter,');

  // Range movement is a preview. Only the two ends and the completed aperture action commit.
  program = replace(program, 'function tween(start, end, length, render, current) {',
    'function tween(start, end, length, render, current, finish = () => {}) {');
  program = replace(program, '      render(end);\n      return;',
    '      render(end);\n      if (current()) finish();\n      return;');
  program = replace(program, '      if (fraction < 1) requestAnimationFrame(tick);',
    '      if (fraction < 1) requestAnimationFrame(tick);\n      else if (current()) finish();');
  program = replace(program, 'tween(view, value, duration, updateView, isCurrent);',
    'tween(view, value, duration, updateView, isCurrent, settleView);');
  program = replace(program, "tween(aperture, end, 490, setAperture, () => run === runningView && section === 'field');",
    "tween(aperture, end, 490, setAperture, () => run === runningView && section === 'field', settleView);");
  program = replace(program, "      if (aperture === 1) note.textContent = findings.window.text;",
    "      if (aperture === 1) note.textContent = findings.window.text;\n      if (!cancelled) settleView();");
  program = replace(program, "    note.textContent = view > .985 ? findings.exterior.text",
    "    settleView();\n    note.textContent = view > .985 ? findings.exterior.text");
  program = replace(program,
    "  for (const button of query('[data-frame]')) button.addEventListener('click', () => showFrame(Number(button.dataset.frame), true));",
    "  for (const button of query('[data-frame]')) button.addEventListener('click', () => window.EarthSlides.endpoint(button.dataset.frame));");
  program = replace(program, '      showFrame(order[order.indexOf(frame) + 1], true);',
    '      void window.EarthSlides.endpoint(String(order[order.indexOf(frame) + 1]));');

  program = replace(program, "  setSection('start', { focus: false });",
    `  function settleView() {
    if (section !== 'field') return;
    if (view >= .985) void window.EarthSlides.endpoint('exterior');
    else if (view <= .015) void window.EarthSlides.endpoint(aperture >= .5 ? 'window' : 'empty');
  }

  function paintEndpoint(key, options = {}) {
    work.dataset.endpoint = key ?? '';
    if (section === 'roll' && frames[key]) {
      showFrame(Number(key), options.animate ?? true);
      return;
    }
    if (section !== 'field' || !key) return;
    ++runningView;
    const restore = options.restore;
    if (restore) {
      crops[restore.kind] = { ...restore.region };
      activeEvidence = restore.kind;
    }
    if (key === 'empty') aperture = 0;
    else if (key === 'window') aperture = 1;
    updateView(key === 'exterior' ? 1 : 0);
    if (restore) note.textContent = '已回到你留下的裁片。任务时刻 075:48:17，原视角与取景范围已恢复。';
    else if (key === 'empty') note.textContent = '检查 5 号窗的边界，再拉到舱外。任务时钟停在同一秒。';
    else note.textContent = findings[key].text;
  }

`
    +
    "  window.EarthStagePort = { render: paintSection, current: () => section, plot, drawCrop, "
    + "evidence: () => evidence.get(activeEvidence), focusPrimary: () => byId('forward').focus({preventScroll:true}), setEndpoint: paintEndpoint };\n"
    + "  paintSection('start', { focus: false, direct:true });");
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1"><title>地出 · 共享取证台</title>'
    + '<style>' + style + '\n' + stageStyle + '</style></head><body>'
    + body + '<script>window.earthriseSlideIds=' + JSON.stringify(sceneIds) + ';window.earthriseSceneStates='
    + JSON.stringify(sceneStates) + ';</script><script>'
    + paper + '\n' + program + '\n' + director + '</script></body></html>';
}

function mountIndex(sceneIds) {
  const entries = [...document.querySelectorAll('[data-stage-nav]')];
  let unbind = [];
  window.courseNavigationReady?.then(nav => {
    const move = () => {
      const location = nav.readLocation();
      for (const button of entries) {
        if (sceneIds[button.dataset.stageNav] === location) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
      }
      const count = entries.findIndex(b => b.getAttribute('aria-current') === 'step');
      document.querySelector('#formal-count').textContent = String(Math.max(0, count) + 1).padStart(2, '0') + ' / 05';
    };
    move();
    const unsubscribe = nav.subscribe(move);
    unbind = entries.map(button => nav.bindControl(button, {
      type: 'scene.go', sceneId: sceneIds[button.dataset.stageNav], transition: { effect: 'none' }
    }));
    addEventListener('pagehide', () => {
      unsubscribe();
      unbind.forEach(dispose => dispose());
    }, { once: true });
  }).catch(() => {});
}

export function indexDocument(sceneIds) {
  const entries = [
    ['start', '目击'], ['field', '同秒调查'], ['roll', '窗号'], ['photo', '首幅彩照'], ['archive', '档案回访']
  ];
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>地出 · 正式进度</title><style>'
    + 'html,body{margin:0;height:100%;background:transparent;color:#e5e9de;font:17px system-ui,sans-serif}'
    + 'header{height:69px;display:grid;grid-template-columns:1fr auto 1fr;gap:42px;align-items:center;border-bottom:1px solid #ccd8c447}'
    + '.word{display:flex;gap:14px;align-items:center;font-size:23px;letter-spacing:.08em}.word i{width:30px;height:30px;border-radius:50%;border:1px solid #d3dfb28a;background:radial-gradient(circle at 70% 26%,#fae0a8 0 9%,transparent 11%),linear-gradient(153deg,transparent 57%,#838976 58%,#313c33 87%)}'
    + 'small,output{color:#acb7aa;font:13px Consolas,monospace;letter-spacing:.10em}output{justify-self:end;color:#dde8c4}'
    + 'nav{display:flex;gap:35px;height:100%}button{background:transparent;color:#b9c2b6;border:0;border-bottom:2px solid transparent;font:inherit;cursor:pointer;min-width:61px}'
    + 'button:hover,button[aria-current]{color:#edf2e3}button[aria-current]{border-bottom-color:#d3dfb2}'
    + 'button:focus-visible{outline:2px solid #d3dfb2;outline-offset:-4px}</style><body>'
    + '<header><span class="word"><i aria-hidden="true"></i>地出 <small lang="en">EARTHRISE</small></span>'
    + '<nav aria-label="正式章节">' + entries.map(([key, label], i) =>
      '<button type="button" data-stage-nav="' + key + '"' + (i === 0 ? ' aria-current="step"' : '') + '>' + label + '</button>').join('')
    + '</nav><output id="formal-count" aria-label="正式章节进度">01 / 05</output></header><script>(' + mountIndex.toString() + ')('
    + JSON.stringify(sceneIds) + ');</script></body></html>';
}
