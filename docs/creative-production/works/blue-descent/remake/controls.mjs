const names = {
  light: '观察光', counterlight: '腹部亮度', snow: '海洋雪追踪', sinking: '继续追踪',
};

export const HOTSPOT_CSS = `
.blue-instrument{position:absolute;inset:0;color:#e5efec;font:500 20px 'Blue Descent Sans','Microsoft YaHei',sans-serif}
.blue-instrument button,.blue-instrument input{font:inherit;color:inherit}
.blue-instrument :focus-visible{outline:2px solid #f4c695;outline-offset:4px}
.blue-field{position:absolute;inset:0;touch-action:none;cursor:crosshair;overflow:hidden;border:1px solid #80c8c64c}
.blue-aim{position:absolute;left:var(--blue-x,56%);top:var(--blue-y,43%);width:36px;height:36px;pointer-events:none;border:1px solid #bce9e4;border-radius:50%;transform:translate(-50%,-50%);box-shadow:0 0 18px #a9e1de50}
.blue-aim::before,.blue-aim::after{content:'';position:absolute;background:#bce9e4}
.blue-aim::before{top:50%;left:-5px;width:9px;height:1px}.blue-aim::after{left:50%;top:-5px;height:9px;width:1px}
.blue-controls{position:absolute;right:11px;bottom:13px;left:11px;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 18px;background:#05141ceb;border-top:1px solid #5a8b99}
.blue-controls label{display:flex;align-items:center;gap:16px;white-space:nowrap}
.blue-controls input[type=range]{width:160px;accent-color:#91d6d1;cursor:pointer}
.blue-controls output{flex:1;text-align:right;color:#b9d6da;font-size:17px}
.blue-controls button{min-height:38px;padding:5px 12px;border:1px solid #527883;background:#112c37;cursor:pointer}
.blue-controls button:hover,.blue-controls button[aria-pressed=true]{background:#234e57}
`;

export function hotspotMarkup(key) {
  if (key === 'counterlight') {
    return `<div class="blue-instrument"><div class="blue-controls"><label>腹部亮度 <input type="range" min="0" max="100" value="43" data-blue-action="belly-slider"></label><output aria-live="polite">腹部比上方微光暗</output></div></div>`;
  }
  const light = key === 'light';
  const controls = light
    ? `<label>红光分量 <input type="range" min="0" max="100" value="80" data-blue-action="red-slider"></label><output aria-live="polite">红光 80%</output>`
    : `<button type="button" data-blue-action="snow-toggle" aria-pressed="false">暂停沉降</button><button type="button" data-blue-action="snow-reset">取消追踪</button><output aria-live="polite">选择一粒悬浮物</output>`;
  return `<div class="blue-instrument"><div class="blue-field" tabindex="0" role="group" aria-label="${names[key]}，方向键定位${light ? '' : '，回车追踪'}" data-blue-action="${light ? 'light-hotspot' : 'snow-target'}"><span class="blue-aim" aria-hidden="true"${light ? '' : ' hidden'}></span></div><div class="blue-controls">${controls}</div></div>`;
}

/** Shared by the scoped Source and the independent HTML comparison. */
export function mountHotspot(root, key, dispatch, statePort) {
  const instrument = root.querySelector('.blue-instrument');
  const field = root.querySelector('.blue-field');
  const aim = root.querySelector('.blue-aim');
  const output = root.querySelector('output');
  const slider = root.querySelector('input');
  const pause = root.querySelector('[data-blue-action="snow-toggle"]');
  const reset = root.querySelector('[data-blue-action="snow-reset"]');
  const cleanups = [];
  const on = (element, event, handler) => {
    if (!element) return;
    element.addEventListener(event, handler);
    cleanups.push(() => element.removeEventListener(event, handler));
  };
  const light = key === 'light';
  const clamp = value => Math.max(0, Math.min(1, value));
  let x = .56, y = .43;
  let paused = false, pointer = null, frame = 0;
  function setPause(value) {
    paused = value;
    if (!pause) return;
    pause.textContent = paused ? '继续沉降' : '暂停沉降';
    pause.setAttribute('aria-pressed', String(paused));
  }
  function setSliderFeedback(value) {
    output.textContent = light ? `红光 ${slider.value}%`
      : value < .45 ? '腹部比上方微光暗' : value > .7 ? '腹部比上方微光亮' : '亮度接近，剪影减弱';
  }
  function updateAim() {
    aim.hidden = false;
    aim.style.setProperty('--blue-x', `${x * 100}%`);
    aim.style.setProperty('--blue-y', `${y * 100}%`);
  }
  function queueLight() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      dispatch({ type: 'light.move', x, y });
    });
  }
  function position(event) {
    const bounds = field.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    x = clamp((event.clientX - bounds.left) / bounds.width);
    y = clamp((event.clientY - bounds.top) / bounds.height);
    updateAim();
    if (light) queueLight();
  }
  function selectSnow() {
    updateAim();
    dispatch({ type: 'snow.select', x, y });
    output.textContent = '正在追踪选区附近的颗粒';
  }
  on(field, 'pointerdown', event => {
    if (event.button !== 0) return;
    field.focus({ preventScroll: true });
    position(event);
    if (!light) { selectSnow(); return; }
    pointer = event.pointerId;
    field.setPointerCapture(pointer);
  });
  on(field, 'pointermove', event => { if (pointer === event.pointerId) position(event); });
  on(field, 'lostpointercapture', () => { pointer = null; });
  on(field, 'keydown', event => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (direction) {
      event.preventDefault(); event.stopPropagation();
      x = clamp(x + direction[0] * .04); y = clamp(y + direction[1] * .04);
      updateAim();
      if (light) queueLight();
    } else if (!light && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault(); event.stopPropagation(); selectSnow();
    }
  });
  on(slider, 'input', () => {
    const value = Number(slider.value) / 100;
    dispatch({ type: light ? 'light.red' : 'light.belly', value });
    setSliderFeedback(value);
  });
  on(slider, 'keydown', event => event.stopPropagation());
  on(pause, 'click', () => {
    setPause(!paused);
    dispatch({ type: 'snow.pause', value: paused });
  });
  on(reset, 'click', () => {
    aim.hidden = true;
    setPause(false);
    output.textContent = '选择一粒悬浮物';
    dispatch({ type: 'snow.reset' });
  });
  function sync(facts) {
    if (!facts) return;
    if (pause) {
      setPause(Boolean(facts.paused));
      output.textContent = facts.selectedId == null ? '选择一粒悬浮物' : '正在追踪选区附近的颗粒';
    } else if (slider) {
      const value = light ? facts.red : facts.belly;
      if (Number.isFinite(value)) { slider.value = String(Math.round(value * 100)); setSliderFeedback(value); }
    }
  }
  if (statePort) {
    sync(statePort.read());
    cleanups.push(statePort.subscribe(sync));
  }
  instrument.dataset.blueInputReady = 'true';
  return () => { delete instrument.dataset.blueInputReady; cancelAnimationFrame(frame); cleanups.forEach(cleanup => cleanup()); };
}

export const NAVIGATION_CSS = `
.blue-nav{position:absolute;inset:0;display:flex;align-items:center;gap:22px;padding:0 85px;color:#e5efec;font:500 20px 'Blue Descent Sans','Microsoft YaHei',sans-serif;background:#04131bea}
.blue-nav::before{position:absolute;inset:0 85px auto;height:1px;background:#547783;content:''}
.blue-nav .blue-nav-progress{position:absolute;left:85px;right:85px;top:0;height:2px;transform-origin:left;background:#9ccecd;transform:scaleX(var(--blue-progress,0))}
.blue-nav button{color:inherit;font:inherit;min-height:42px;padding:6px 10px;background:transparent;border:1px solid transparent;cursor:pointer;white-space:nowrap}
.blue-nav button:hover,.blue-nav button[aria-current=true]{background:#12303e;border-color:#4c7079}
.blue-nav button:focus-visible{outline:2px solid #f4c695;outline-offset:3px}.blue-nav button:disabled{opacity:.35;cursor:default}
.blue-nav-next{min-width:160px}.blue-nav-gap{flex:1}.blue-nav-chapter{color:#9ebec7}.blue-nav-count{font-variant-numeric:tabular-nums;color:#adc7cd;white-space:nowrap}.blue-nav-depth{color:#9cd3ce;white-space:nowrap}.blue-nav-jumps{display:flex;gap:5px}
`;

export function navigationMarkup(items) {
  const jumps = items.length === 3
    ? `<span class="blue-nav-jumps">${items.map(({ index }) => {
      const label = String(index).padStart(2, '0');
      return `<button type="button" data-blue-action="go-${label}" data-blue-jump="${index}">${label}</button>`;
    }).join('')}</span>`
    : '<button type="button" data-blue-action="route" data-blue-jump="2">航线</button>';
  return `<nav class="blue-nav" aria-label="下潜航线"><span class="blue-nav-progress" aria-hidden="true"></span>${jumps}<span class="blue-nav-count"></span><span class="blue-nav-chapter"></span><span class="blue-nav-depth"></span><span class="blue-nav-gap"></span><button type="button" data-blue-action="fullscreen" aria-label="全屏观看">全屏</button><button type="button" data-blue-action="previous" aria-label="上一幕">←</button><button type="button" class="blue-nav-next" data-blue-action="next" aria-label="下一幕">继续 →</button></nav>`;
}

export function mountNavigation(root, items, port) {
  const nav = root.querySelector('.blue-nav');
  const next = nav.querySelector('[data-blue-action="next"]');
  const previous = nav.querySelector('[data-blue-action="previous"]');
  const fullscreen = nav.querySelector('[data-blue-action="fullscreen"]');
  const count = nav.querySelector('.blue-nav-count');
  const chapter = nav.querySelector('.blue-nav-chapter');
  const depth = nav.querySelector('.blue-nav-depth');
  const jumps = [...nav.querySelectorAll('[data-blue-jump]')];
  let bindings = [];
  let active;
  function refresh() {
    const location = port.readLocation();
    const position = items.findIndex(item => item.id === location);
    if (position < 0 || position === active) return;
    active = position;
    const item = items[position];
    const isLast = position === items.length - 1;
    count.textContent = `${String(item.index).padStart(2, '0')} / ${items.length === 3 ? '20' : String(items.length).padStart(2, '0')}`;
    chapter.textContent = item.chapter;
    depth.textContent = item.depthLabel;
    next.textContent = isLast ? '回到起点 ↺' : item.nextLabel;
    previous.disabled = position === 0;
    nav.style.setProperty('--blue-progress', String((position + 1) / items.length));
    bindings.forEach(off => off());
    const scene = target => ({ type: 'scene.go', sceneId: target.id, transition: { effect: 'none' } });
    bindings = [port.bindControl(next, scene(items[(position + 1) % items.length]))];
    if (position > 0) bindings.push(port.bindControl(previous, scene(items[position - 1])));
    for (const button of jumps) {
      const target = items.find(candidate => candidate.index === Number(button.dataset.blueJump));
      if (!target) continue;
      button.setAttribute('aria-current', String(target.id === item.id));
      bindings.push(port.bindControl(button, scene(target)));
    }
    nav.dataset.blueInputReady = 'true';
  }
  refresh();
  const close = port.subscribe(refresh);
  const closeFullscreen = port.bindControl(fullscreen, { type: 'player.fullscreen.toggle' });
  return () => { delete nav.dataset.blueInputReady; close(); closeFullscreen(); bindings.forEach(off => off()); };
}

const page = (title, css, markup, script) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}${css}</style><body>${markup}<script>${script}</script></body></html>`;

export function buildNavigationHTML(items) {
  const script = `(async()=>{const port=await window.courseNavigationReady;const cleanup=(${mountNavigation.toString()})(document,${JSON.stringify(items)},port);window.addEventListener('pagehide',cleanup,{once:true})})().catch(console.error);`;
  return page('深蓝之下 · 航线控制', NAVIGATION_CSS, navigationMarkup(items), script);
}

export function buildHotspotHTML(key) {
  return page(names[key], HOTSPOT_CSS, hotspotMarkup(key), 'document.documentElement.dataset.blueInstrument = "ready";');
}

export function buildHotspotEnhancement(key) {
  return `export default function enhance(context) {\n  const root = context.root.querySelector('.blue-instrument') ? context.root : context.root.ownerDocument;\n  const key = 'blue-descent.instrument';\n  const cleanup = (${mountHotspot.toString()})(root, ${JSON.stringify(key)}, payload => context.scope.events.emit('blue-descent.action', payload), { read: () => context.scope.state.get(key), subscribe: listener => context.scope.state.subscribe(key, listener) });\n  context.scope.cleanup(cleanup);\n}`;
}
