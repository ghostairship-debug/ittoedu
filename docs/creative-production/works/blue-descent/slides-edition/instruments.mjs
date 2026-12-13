const channel = 'blue-slides.world';
const actions = 'blue-slides.action';

const shared = `*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}body{color:#eef0e8;font:500 22px/1.5 'Blue Descent Sans','Microsoft YaHei',sans-serif}button,input{font:inherit;color:inherit}button{cursor:pointer}button:disabled{cursor:default}button:focus-visible,input:focus-visible{outline:2px solid #a4e2d6;outline-offset:-2px}[hidden]{display:none!important}`;
const instrument = `body{padding:8px 8px 4px}main{min-width:0;display:grid;gap:11px}h3,p{margin:0}h3{font-size:22px;line-height:1.3}.control-line{display:grid;gap:4px;font-size:18px;line-height:1.3}.control-line span{display:flex;justify-content:space-between;gap:8px;color:#c9d8d6}output{color:#b2e6dd;font-variant-numeric:tabular-nums}.control-line input{width:100%;height:21px;margin:0;accent-color:#9bdaca}.control-line input:focus-visible{outline-offset:-2px}.opts{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.options-stacked{display:grid;gap:5px}.options-stacked label{font-size:17px;line-height:1.5;display:flex;gap:.6em;align-items:baseline}.options-stacked input{accent-color:#a5ddca;flex:none}button{min-height:38px;padding:5px 12px;border:1px solid #4d7479;border-radius:4px;background:#0c2025;color:#eaf0e9;font-size:18px;line-height:1.45}button:hover,button[aria-pressed=true]{border-color:#9bdaca;background:#163c43;color:#d1f3ec}button:disabled{opacity:.53}.action{justify-self:start}.action.strong{background:#a6dfd1;color:#071b20;border-color:#a6dfd1}.response{padding-left:10px;border-left:1px solid #609b91;color:#c6e5e0;font-size:18px;line-height:1.45;min-height:28px}.small{font-size:17px;color:#b9d0cd}.journal{list-style:none;margin:0;padding:0;color:#dbe9e5;font-size:16.5px;line-height:1.38}.journal li{padding:4px 0;border-bottom:1px solid #3a595a}.journal li.empty{color:#b5cac7}.pressure-number{font:400 35px/1.3 Consolas,monospace;color:#b2e6dd}.pressure-track{position:relative;background:#204046;height:5px;border-radius:99px;overflow:hidden}.pressure-track i{position:absolute;inset:0;background:linear-gradient(90deg,#4d887e,#bce6d8);transform-origin:left;transform:scaleX(var(--pressure-progress,0));transition:transform 120ms ease-out}@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important}}`;

function page(title, css, body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${shared}${css}</style></head><body>${body}<script>document.documentElement.dataset.blueSlidesShell="ready"</script></body></html>`;
}

const range = (action, label, value, min = 0) => `<label class="control-line"><span>${label}<output data-output="${action}"></output></span><input type="range" aria-label="${label}" data-action="${action}" min="${min}" max="100" value="${value}"></label>`;
const feedback = '<p class="response" data-feedback role="status"></p>';
const widgetBodies = {
  surface: `<button class="action strong" data-go="fish" type="button">沿光线下潜 ↓</button><p class="small">底部航线可直接回看任何观测点。</p>`,
  fish: `${range('fish.angle','观察视点',-72,-100)}${range('fish.top','上方残留光',58)}${range('fish.belly','鱼腹发光',12)}${feedback}<button type="button" class="action" data-action="fish.record">记下光线对照</button>`,
  pressure: `<label class="control-line"><span>设定试验深度 <output data-pressure-depth>4000 米</output></span><input type="range" aria-label="压力试验深度，单位米" min="0" max="4000" step="10" value="4000" data-pressure></label><p class="pressure-number" data-pressure-number aria-live="off">40.3 MPa</p><div class="pressure-track" aria-hidden="true"><i></i></div><p class="small" data-pressure-note>约 398 个标准大气压，含海面大气压。</p>`,
  snow: `<div class="opts"><button type="button" data-action="snow.lock">锁定这粒海洋雪</button><button type="button" data-action="snow.pause" hidden>暂停轨迹</button></div><div class="opts" aria-label="比较三种可能去向"><button type="button" data-fate="eat" aria-pressed="false">动物摄食</button><button type="button" data-fate="break" aria-pressed="false">微生物分解</button><button type="button" data-fate="sink" aria-pressed="false">继续沉降</button></div>${feedback}`,
  vent: `<div class="opts" aria-label="热液循环环节"><button type="button" data-vent-step="0">下渗</button><button type="button" data-vent-step="1">受热反应</button><button type="button" data-vent-step="2">涌出混合</button></div>${feedback}<button type="button" class="action strong" data-go="smoker">对位查看真实羽流 →</button>`,
  smoker: `<button type="button" class="action" data-action="vent.record" aria-pressed="false">标记可见的羽流</button>${feedback}`,
  journal: '<ul class="journal" data-journal aria-label="亲自记录的证据"></ul>',
  evidence: `<div class="options-stacked" aria-label="选择下一步取证"><label><input type="radio" name="evidence" value="image">拍更清晰的照片</label><label><input type="radio" name="evidence" value="flow">只量羽流高度</label><label><input type="radio" name="evidence" value="sample">对比采集管虫和周围水样</label></div>${feedback}`,
};

function mountWidget(context, widget, stateName, actionName, formal) {
  const root = context.root.querySelector('main') ?? context.root.ownerDocument.querySelector('main');
  const view = root.ownerDocument.defaultView;
  const q = selector => root.querySelector(selector);
  const all = selector => [...root.querySelectorAll(selector)];
  const output = q('[data-feedback]');
  const send = (type, value) => context.scope.events.emit(actionName, value === undefined ? { type } : { type, value });
  const angleName = angle => angle < -0.34 ? '侧视' : angle < 0.54 ? '斜视' : '腹视';
  const pct = value => `${Math.round(value * 100)}%`;
  const fates = { eat: ['动物摄食','部分有机物转入动物体内。','同一颗粒被摄食后进入食物网。'], break: ['微生物分解','颗粒在同一水层逐步散开。','部分有机物被微生物利用和转化。'], sink: ['继续沉降','颗粒携带有机物继续远离表层。','它可以在更深水层或海底被利用。'] };
  const steps = ['冷海水沿岩石裂隙下渗。','海水受热并和岩石反应，携带溶解物质。','热液回到海底，和冷海水混合后析出矿物。'];
  const evidence = { image: '照片可以记录管虫的样子和位置。测营养来源还要看样本。', flow: '羽流高低说明一部分热液活动。还要取样才能寻找碳源。', sample: '比较管虫和当地水样，可核查共生微生物、反应物和碳源。' };
  const reductions = view.matchMedia('(prefers-reduced-motion: reduce)');
  const pressure = q('[data-pressure]');
  let lastRecord;
  let remembered = '';
  let response = '';
  const show = text => { if (output && output.textContent !== text) output.textContent = text; };

  function fishMessage(fish) {
    if (fish.angle < 0.54) return '转到腹面，比较剪影与上方水层。';
    const difference = fish.belly - fish.top;
    if (difference < -0.13) return '腹部偏暗，轮廓像盖在亮水层上的剪影。';
    if (difference > 0.13) return '腹部过亮，轮廓重新显出来了。';
    if (fish.top < 0.1 && fish.belly < 0.1) return '上下几乎无光。提高上方光再观察。';
    return '亮度接近时轮廓融入背景，这叫反照明。';
  }

  function sync(state) {
    if (!state) return;
    if (pressure && Number.isFinite(state.pressureDepth)) {
      pressure.value = state.pressureDepth;
      syncPressure(state.pressureDepth);
    }
    if (widget === 'fish' && state.fish) {
      const fish = state.fish;
      for (const [key, name] of [['angle','angle'], ['top','top'], ['belly','belly']]) {
        const input = q(`[data-action="fish.${name}"]`);
        const readout = q(`[data-output="fish.${name}"]`);
        if (input && input.value !== String(Math.round(fish[key] * 100))) input.value = Math.round(fish[key] * 100);
        if (readout) readout.textContent = key === 'angle' ? angleName(fish.angle) : pct(fish[key]);
      }
      const saved = state.journal?.fish;
      const match = saved && ['angle','top','belly'].every(key => Math.abs(saved[key] - fish[key]) < 0.005);
      const record = q('[data-action="fish.record"]');
      const label = match ? '已记入手记' : '记下光线对照';
      if (record.textContent !== label) record.textContent = label;
      show(fishMessage(fish));
    }
    if (widget === 'snow' && state.snow) {
      const { choice, tracked, paused, finished } = state.snow;
      const lock = q('[data-action="snow.lock"]');
      lock.setAttribute('aria-pressed', String(tracked));
      lock.textContent = tracked ? '已锁定 · 重新追踪' : '锁定这粒海洋雪';
      const pause = q('[data-action="snow.pause"]');
      pause.hidden = !choice || finished || reductions.matches;
      pause.textContent = paused ? '继续追踪' : '暂停轨迹';
      pause.setAttribute('aria-pressed', String(paused));
      for (const button of all('[data-fate]')) button.setAttribute('aria-pressed', String(button.dataset.fate === choice));
      show(!tracked ? '点击观测窗或本按钮锁定颗粒。' : !choice ? '现在可比较同一颗粒的三种去向。' : fates[choice][finished ? 2 : 1]);
      root.dataset.snow = finished ? 'recorded' : paused ? 'paused' : choice ? 'following' : tracked ? 'locked' : 'open';
    }
    if (widget === 'vent' && !formal && state.vent) {
      for (const button of all('[data-vent-step]')) button.setAttribute('aria-pressed', String(Number(button.dataset.ventStep) === state.vent.step));
      show(steps[state.vent.step]);
    }
    if (widget === 'smoker') {
      const recorded = Boolean(state.journal?.plume);
      const button = q('[data-action="vent.record"]');
      button.setAttribute('aria-pressed', String(recorded));
      button.textContent = recorded ? '羽流已记入手记' : '标记可见的羽流';
      show(recorded ? '记下了从烟囱顶部上升的深色羽流。' : '也可直接点观测窗中的羽流锚点。');
    }
    if (widget === 'journal') {
      const journal = state.journal ?? {};
      const fingerprint = JSON.stringify(journal);
      if (fingerprint !== lastRecord) {
        lastRecord = fingerprint;
        const lines = [];
        if (journal.fish) lines.push(`反照明 · ${angleName(journal.fish.angle)}，上方 ${pct(journal.fish.top)}，腹部 ${pct(journal.fish.belly)}`);
        if (journal.snow?.length) lines.push(`海洋雪 · ${journal.snow.map(key => fates[key]?.[0]).filter(Boolean).join('、')}`);
        if (journal.plume) lines.push('档案 · 深色羽流从烟囱顶部上升');
        const notes = q('[data-journal]');
        notes.replaceChildren(...(lines.length ? lines : ['返回沿途观测点，记录你亲自看到的证据。']).map(line => {
          const item = root.ownerDocument.createElement('li');
          if (!lines.length) item.className = 'empty';
          item.textContent = line;
          return item;
        }));
      }
    }
    if (widget === 'evidence' && !formal && !response) show('选择一项，查看需要哪类证据。');
    if (widget === 'plume') {
      const mark = q('[data-action="vent.record"]');
      mark.setAttribute('aria-pressed', String(Boolean(state.journal?.plume)));
    }
  }

  for (const input of all('input[data-action]')) {
    input.addEventListener('input', () => send(input.dataset.action, Number(input.value) / 100));
  }
  for (const button of all('button[data-action]')) button.addEventListener('click', () => send(button.dataset.action));
  for (const button of all('[data-fate]')) button.addEventListener('click', () => send('snow.fate', button.dataset.fate));
  if (formal) {
    const buttons = all('[data-vent-step]');
    const radios = all('[name="evidence"]');
    const ctl = context.teacherController;
    const action = stateId => ({ type:'scene.go', sceneId:formal.sceneId, targetStateId:stateId });
    for (const button of buttons) {
      const off = ctl.bindControl(button, action(formal.choices[button.dataset.ventStep]));
      context.scope.cleanup(off);
    }
    for (const radio of radios) radio.addEventListener('change', () => {
      if (radio.checked) void ctl.execute(action(formal.choices[radio.value]), context.scope.signal);
    });
    const syncSelection = () => {
      const stateId = context.interactions?.currentStateId();
      for (const button of buttons) button.setAttribute('aria-pressed', String(formal.choices[button.dataset.ventStep] === stateId));
      for (const radio of radios) radio.checked = formal.choices[radio.value] === stateId;
    };
    syncSelection();
    context.scope.cleanup(ctl.subscribe(syncSelection));
  } else {
    for (const button of all('[data-vent-step]')) button.addEventListener('click', () => send('vent.step', Number(button.dataset.ventStep)));
    for (const choice of all('[name="evidence"]')) {
      choice.addEventListener('change', () => { response = choice.value; show(evidence[response]); });
    }
  }
  for (const button of all('[data-go]')) button.addEventListener('click', () => {
    if (button.dataset.go === 'smoker') send('vent.archive');
    else context.scope.events.emit(actionName, { type: 'go', key: button.dataset.go });
  });
  function syncPressure(depth) {
    const total = 101325 + 1025 * 9.81 * depth;
    if (remembered === String(depth)) return;
    remembered = String(depth);
    q('[data-pressure-depth]').textContent = `${depth} 米`;
    q('[data-pressure-number]').textContent = `${(total / 1e6).toFixed(1)} MPa`;
    q('[data-pressure-note]').textContent = `约 ${(total / 101325).toFixed(depth < 50 ? 1 : 0)} 个标准大气压，含海面大气压。`;
    root.style.setProperty('--pressure-progress', String(depth / 4000));
  }
  if (pressure) {
    pressure.addEventListener('input', () => {
      const depth = Number(pressure.value);
      syncPressure(depth);
      send('pressure.depth', depth);
    });
    syncPressure(Number(pressure.value));
  }
  root.dataset.ready = 'true';
  sync(context.scope.state.get(stateName));
  context.scope.cleanup(context.scope.state.subscribe(stateName, sync));
}

export function buildWidgetHTML(widget, { formal = false } = {}) {
  if (widget === 'plume') return page('档案羽流锚点', 'main,button{width:100%;height:100%}button{border:1px solid #e3f8ee;border-radius:50%;background:#0c202541;box-shadow:0 0 18px #a3ead347;color:#d5f5dc}button[aria-pressed=true]{background:#338c72b7}button::before{content:"";display:block;width:5px;height:5px;margin:auto;border:1px solid currentColor;border-radius:50%}', '<main><button type="button" data-action="vent.record" aria-label="标记档案画面内的羽流" aria-pressed="false"></button></main>');
  const body = widgetBodies[widget];
  if (!body) throw new Error(`Unknown instrument ${widget}`);
  const content = formal ? body.replace(feedback, '<div aria-hidden="true" style="height:60px"></div>') : body;
  return page(`观测仪器 · ${widget}`, instrument, `<main aria-label="当前页观测仪器" data-widget="${widget}">${content}</main>`);
}

export function buildWidgetEnhancement(widget, formal) {
  return `const mountWidget=${mountWidget.toString()};\nexport default {document:'web',mount(context){mountWidget(context,${JSON.stringify(widget)},${JSON.stringify(channel)},${JSON.stringify(actions)},${JSON.stringify(formal)});return {update(){},dispose(){}}}};`;
}

export function buildSourcesHTML(sources) {
  const css = `body{padding:8px 5px}h3{margin:0 0 12px;color:#c5eadf;font:500 21px/1.35 'Blue Descent Sans','Microsoft YaHei',sans-serif}ul{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 21px;margin:0;padding:0;list-style:none}a{display:block;color:#bed0ce;text-decoration:underline;text-decoration-color:#4e7677;text-underline-offset:.25em;font-size:17px;line-height:1.5}a:hover,a:focus-visible{color:#d1f6e5;text-decoration-color:currentColor}`;
  return page('科学资料和影片出处', css, `<h3>科学资料和影片出处</h3><ul>${Object.values(sources).map(({label,href}) => `<li><a href="${href}" target="_blank" rel="noopener noreferrer">${label} ↗</a></li>`).join('')}</ul>`);
}

const navStyle = `nav{display:grid;align-items:center;grid-template-columns:minmax(240px,1fr) auto minmax(215px,1fr);height:100%;padding:12px 25px 24px;gap:20px;background:#08151a;border-top:1px solid #365b62}.ident{display:grid;gap:0;align-content:center}.ident output{font:500 31px/1.1 Consolas,monospace;font-variant-numeric:tabular-nums;color:#c5f3e7}.ident span{color:#a0b8b6;font-size:15px;letter-spacing:.04em}.jumps{display:flex;gap:3px;align-items:center}.jumps button{min-width:51px;border:0;border-bottom:2px solid transparent;background:none;color:#a6baba;padding:6px 7px;white-space:nowrap;font-size:16px}.jumps button:hover,.jumps button[aria-current]{color:#d1f4e9;border-color:#b9e3d4}.controls{display:flex;align-items:center;justify-content:end;gap:7px}.controls button{border:1px solid #42656b;padding:7px 13px;border-radius:4px;background:#12282f;color:#c8ece4;font-size:17px;min-height:46px;white-space:nowrap}.controls [data-blue-next]{min-width:125px;background:#a4dcce;color:#091e22;border-color:#a4dcce}.controls button:disabled{opacity:.52}.depth-line{position:absolute;left:25px;right:25px;bottom:12px;height:2px;background:#25444c}.depth-line i{position:absolute;inset:0;background:#95d1c7;transform:scaleX(var(--blue-progress,0));transform-origin:left}.depth-line b{position:absolute;top:-2px;width:6px;height:6px;border-radius:50%;background:#4c777b;left:var(--blue-stop);translate:-50% 0}.depth-line b[data-passed]{background:#b5ead9}`;

function mountNav(context, items, stateName, actionName) {
  const nav = context.root.querySelector('nav') ?? context.root.ownerDocument.querySelector('nav');
  const q = selector => nav.querySelector(selector);
  const forward = q('[data-blue-next]');
  const back = q('[data-blue-prev]');
  const jumpList = [...nav.querySelectorAll('[data-blue-jump]')];
  const marks = [...nav.querySelectorAll('[data-blue-depth-stop]')];
  const route = key => { if (key) context.scope.events.emit(actionName, { type: 'go', key }); };
  let previousKey = '';
  let nextKey = '';

  function paint(state) {
    if (!state) return;
    const index = Math.max(0, items.findIndex(item => item.key === state.key));
    const active = items[index];
    const depth = Math.round((Number(state.depth) || 0) / 5) * 5;
    nav.style.setProperty('--blue-progress', String(depth / 4000));
    q('[data-blue-reading]').textContent = `${String(depth).padStart(4, '0')} m`;
    q('[data-blue-location]').textContent = `航线深度 · ${active.short}`;
    previousKey = items[index - 1]?.key ?? '';
    nextKey = items[index + 1]?.key ?? items[0].key;
    back.disabled = !previousKey;
    forward.textContent = index >= items.length - 1 ? '回到水面 ↺' : `${items[index + 1].short} →`;
    nav.setAttribute('aria-busy', String(Boolean(state.navigating)));
    for (const button of jumpList) {
      if (button.dataset.blueJump === active.key) button.setAttribute('aria-current', 'location');
      else button.removeAttribute('aria-current');
    }
    for (const mark of marks) mark.toggleAttribute('data-passed', Number(mark.dataset.blueDepthStop) <= depth);
  }

  forward.addEventListener('click', () => route(nextKey || items[1]?.key));
  back.addEventListener('click', () => route(previousKey));
  for (const button of jumpList) button.addEventListener('click', () => route(button.dataset.blueJump));
  paint(context.scope.state.get(stateName) ?? { key: items[0].key, depth: items[0].depth });
  context.scope.cleanup(context.scope.state.subscribe(stateName, paint));
  nav.dataset.ready = 'true';
}

export function buildNavigationHTML(items) {
  const navGeometry = `nav{padding:8px 25px 18px}.ident{display:flex;gap:11px;align-items:center;white-space:nowrap}.ident output{font-size:29px}.ident span{font-size:14px}.depth-line{bottom:9px}`;
  return page('潜航讲台 · 正式航线导航', navStyle + navGeometry,
    `<nav aria-label="正式潜航路线"><div class="ident"><output data-blue-reading aria-live="off">0000 m</output><span data-blue-location>航线深度</span></div><div class="jumps">${items.map(item => `<button type="button" data-blue-jump="${item.key}">${item.short}</button>`).join('')}</div><div class="controls"><button type="button" data-blue-prev aria-label="上一张观测页">←</button><button type="button" data-blue-next>继续下潜 →</button></div><div class="depth-line" aria-hidden="true"><i></i>${[0, 1000, 2000, 3000, 4000].map(depth => `<b data-blue-depth-stop="${depth}" style="--blue-stop:${depth / 40}%"></b>`).join('')}</div></nav>`);
}

export function buildNavigationEnhancement(items) {
  return `const mountNav=${mountNav.toString()};\nexport default {document:'web',mount(context){mountNav(context,${JSON.stringify(items)},${JSON.stringify(channel)},${JSON.stringify(actions)});return {update(){},dispose(){}}}};`;
}

const shutterStyle = `body{pointer-events:none}.shutter{position:absolute;inset:-4% -10%;pointer-events:none;transform:translateX(120%);background:linear-gradient(90deg,transparent 0%,#73918b33 1.4%,#9dc8bf88 2%,#163e4d55 4%,#07171d 9%,#08161d 85%,#112d37 94%,#70999188 98%,transparent 100%);box-shadow:0 0 84px 22px #27526329}.shutter::after{position:absolute;inset:0;content:'';background:linear-gradient(100deg,transparent 0%,transparent 24%,#92ccc625 31%,transparent 40%,transparent 65%,#5f989a13 72%,transparent 84%);clip-path:polygon(9% 0,94% 0,94% 100%,9% 100%)}@media(prefers-reduced-motion:reduce){.shutter{display:none}}`;

function mountShutter(context, stateName) {
  const blade = context.root.querySelector('[data-blue-shutter]') ?? context.root.ownerDocument.querySelector('[data-blue-shutter]');
  const view = blade.ownerDocument.defaultView;
  let running;
  let target;
  function paint(state) {
    if (!state?.navigating) { target = null; return; }
    if (target === state.targetKey || view.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    target = state.targetKey;
    const dir = state.direction < 0 ? -1 : 1;
    running?.cancel();
    running = blade.animate([
      { transform:`translateX(${120 * dir}%) skewX(${-9 * dir}deg)`, offset:0 },
      { transform:`translateX(${18 * dir}%) skewX(${-4 * dir}deg)`, offset:0.29 },
      { transform:`translateX(${dir}%) skewX(0deg)`, offset:0.41 },
      { transform:`translateX(${dir}%) skewX(0deg)`, offset:0.64 },
      { transform:`translateX(${-62 * dir}%) skewX(${-6 * dir}deg)`, offset:0.83 },
      { transform:`translateX(${-122 * dir}%) skewX(${-9 * dir}deg)`, offset:1 },
    ], { duration:state.motionDuration || 1230, easing:'linear' });
    blade.dataset.target = target;
  }
  context.scope.cleanup(context.scope.state.subscribe(stateName, paint));
  context.scope.cleanup(() => running?.cancel());
}

export function buildShutterHTML() {
  return page('阅读窗口折射遮光片', shutterStyle, '<div class="shutter" data-blue-shutter aria-hidden="true"></div>');
}

export function buildShutterEnhancement() {
  return `const mountShutter=${mountShutter.toString()};\nexport default {document:'web',mount(context){mountShutter(context,${JSON.stringify(channel)});return {update(){},dispose(){}}}};`;
}

const gateStyle = `body{pointer-events:none}.gate{position:absolute;left:0;right:0;height:55%;pointer-events:none;background:linear-gradient(180deg,#0a1b22,#122e3a 56%,#23464e 87%,#739b98 99%,#bacfc4);box-shadow:0 2px 19px #192f38cc}.gate::after{content:'';position:absolute;inset:0;background:repeating-linear-gradient(176deg,transparent 0 17px,#9cc2b714 18px 19px,transparent 24px 37px);opacity:.47}.gate:first-of-type{top:0;transform:translateY(-112%);clip-path:polygon(0 0,100% 0,100% 89%,78% 94%,20% 98%,0 94%)}.gate:last-of-type{bottom:0;transform:translateY(112%) rotate(180deg);clip-path:polygon(0 0,100% 0,100% 89%,78% 94%,20% 98%,0 94%)}@media(prefers-reduced-motion:reduce){.gate{display:none}}`;

function mountArchiveGate(context, stateName) {
  const root = context.root.querySelector('[data-blue-gate]') ?? context.root.ownerDocument.querySelector('[data-blue-gate]');
  const panels = [...root.children];
  const view = root.ownerDocument.defaultView;
  const archiveKeys = new Set(['smoker','worms','crossota','rov']);
  let target = null;
  let animations = [];
  function paint(state) {
    if (!state?.navigating) { target = null; return; }
    if (target === state.targetKey) return;
    target = state.targetKey;
    animations.forEach(animation => animation.cancel());
    animations = [];
    const pair = [state.key,state.targetKey];
    if (pair.every(key => ['vent','smoker'].includes(key))) return;
    if (!pair.some(key => archiveKeys.has(key)) || view.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    animations = panels.map((panel,index) => {
      const spread = index ? 1 : -1;
      const position = y => `translateY(${y * spread}%) rotate(${index * 180}deg)`;
      return panel.animate([
        {transform:position(112),offset:0},{transform:position(68),offset:0.26},{transform:position(0),offset:0.41},
        {transform:position(0),offset:0.62},{transform:position(46),offset:0.77},{transform:position(112),offset:1},
      ], {duration:state.motionDuration || 1230,easing:'linear'});
    });
  }
  context.scope.cleanup(context.scope.state.subscribe(stateName,paint));
  context.scope.cleanup(() => animations.forEach(animation => animation.cancel()));
}

export function buildArchiveGateHTML() {
  return page('档案中的光学快门',gateStyle,'<div data-blue-gate aria-hidden="true"><div class="gate"></div><div class="gate"></div></div>');
}

export function buildArchiveGateEnhancement() {
  return `const mountArchiveGate=${mountArchiveGate.toString()};\nexport default {document:'web',mount(context){mountArchiveGate(context,${JSON.stringify(channel)});return {update(){},dispose(){}}}};`;
}
