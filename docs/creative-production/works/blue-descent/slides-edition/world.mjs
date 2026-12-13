import { readFileSync } from 'node:fs';

const engineSource = ['ocean.js', 'fish.js', 'sound.js']
  .map(name => readFileSync(new URL(`../commercial/${name}`, import.meta.url), 'utf8'))
  .join('\n');

export const archiveRect = { x: 36.9, y: 166.62, width: 746.2, height: 419.74 };
export const worldInputFrames = {
  fish: { x: 57.4, y: 205.4, width: 705.2, height: 347.6 },
  snow: { x: 0, y: 92, width: 820, height: 646 },
  sound: { x: 704, y: 22, width: 93, height: 44 },
};

const style = `
  *{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#07151e}
  body{font:500 15px/1.5 "Dive Sans","Microsoft YaHei",sans-serif;color:#e1f2eb}
  .viewport{position:relative;width:100%;height:100%;isolation:isolate;overflow:hidden;background:#07151e}
  .viewport canvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}
  [data-blue-ocean]{z-index:0}[data-blue-fish]{z-index:1;transform-origin:50% 49%}[data-blue-optics]{z-index:2}
  .viewport::before{content:"";position:absolute;inset:0;z-index:3;box-shadow:inset 0 0 0 1px #c9fcf320,inset 0 1px 0 #d8fbf425;pointer-events:none}
  [hidden]{display:none!important}
  .facts{position:absolute;z-index:4;left:23px;right:22px;top:22px;display:flex;justify-content:space-between;align-items:flex-start;pointer-events:none}
  [data-blue-caption]{padding:7px 12px;border:1px solid #b9e8df45;background:#06141de6;letter-spacing:.06em;border-radius:2px}
  [data-blue-caption]::before{content:"";display:inline-block;width:5px;height:5px;margin:0 9px 3px 0;border-radius:50%;background:#a9e7df;box-shadow:0 0 8px #88f9e999}
  .depth{position:absolute;z-index:4;left:23px;bottom:69px;display:flex;align-items:center;gap:12px;background:#06141de6;border:1px solid #b9e8df35;padding:8px 12px;color:#b4d3d3;pointer-events:none}
  [data-blue-reading]{font:500 20px/1 "Cascadia Mono",Consolas,monospace;color:#e2faf1;font-variant-numeric:tabular-nums;letter-spacing:.025em}
  [data-blue-focus]{position:absolute;z-index:4;right:22px;bottom:69px;padding:8px 11px;background:#06141de6;border:1px solid #b9e8df35;color:#b4d3d3;pointer-events:none}
  [data-blue-fish-input]{position:absolute;z-index:3;left:7%;right:7%;top:26%;height:44%;touch-action:none;cursor:grab;border:0;background:transparent}
  [data-blue-fish-input]:active{cursor:grabbing}
  .point{position:absolute;z-index:5;width:52px;height:52px;padding:0;translate:-50% -50%;border-radius:50%;border:1px solid #c8f4ebc9;background:#0b252e5c;color:#ddfff4;cursor:pointer;touch-action:manipulation}
  .point::after{content:"";position:absolute;width:7px;height:7px;inset:0;margin:auto;border:1px solid currentColor;border-radius:50%}
  .point:hover,.point[aria-pressed="true"]{border-color:#e2f9ec;background:#14534f7d}
  [data-blue-sound]{pointer-events:auto;min-width:92px;min-height:39px;border:1px solid #b9e8df55;border-radius:2px;background:#06141de6;color:#c6e1da;font:inherit;cursor:pointer}
  [data-blue-sound]:hover,[data-blue-sound][aria-pressed="true"]{border-color:#c8f4ebad;color:#e2fff3}
  button:focus-visible,[role="slider"]:focus-visible{outline:2px solid #e4fbf4;outline-offset:-4px}
`;

const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function buildWorldHTML({ hero = 'media/water-surface.webp', fish = 'media/fish-reference.webp', vent = 'media/vent-black-smoker-noaa.jpg' } = {}) {
  const media = [hero, fish, vent];
  const inline = media.map(value => /^data:image\//i.test(value) ? value : null);
  const src = index => inline[index] || !media[index] ? '' : ` src="${escape(media[index])}"`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>持续潜航观测窗</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>${style}</style><body>
    <div class="viewport">
      <canvas data-blue-ocean data-blue-world data-key="surface" data-phase="1.000" aria-hidden="true"></canvas>
      <canvas data-blue-fish aria-hidden="true"></canvas><canvas data-blue-optics aria-hidden="true"></canvas>
      <div data-blue-fish-input role="slider" tabindex="0" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="-72" aria-label="旋转鱼的观察角度" hidden></div>
      <button type="button" class="point" data-blue-particle aria-label="锁定这粒海洋雪" aria-pressed="false" hidden></button>
      <div class="facts"><span data-blue-caption>海面 · 情境影像</span><button type="button" data-blue-sound aria-pressed="false">音景：关</button></div>
      <div class="depth"><span>航线深度</span><output data-blue-reading aria-live="off">0000 m</output></div>
      <div data-blue-focus aria-hidden="true" hidden></div>
      <div hidden><img data-blue-hero${src(0)} alt=""><img data-blue-fish-photo${src(1)} alt=""><img data-blue-vent-photo${src(2)} alt=""></div>
      <script type="application/json" data-blue-embedded-images>${JSON.stringify(inline).replace(/</g, '\\u003c')}</script>
    </div><script>document.documentElement.dataset.diveViewport = 'ready';</script></body></html>`;
}

function mountWorld({ root, scope, teacherController, interactions }, items, api, localInputs) {
  const { window, document, performance, DiveOcean, DiveFish, createDiveSound } = api;
  const get = selector => root.querySelector(selector) ?? document.querySelector(selector);
  const canvas = get('[data-blue-world]');
  const fishCanvas = get('[data-blue-fish]');
  const opticsCanvas = get('[data-blue-optics]');
  const optic = opticsCanvas.getContext('2d');
  const fishInput = get('[data-blue-fish-input]');
  const particleInput = get('[data-blue-particle]');
  const soundInput = get('[data-blue-sound]');
  const caption = get('[data-blue-caption]');
  const depthMeter = get('[data-blue-reading]');
  const focusText = get('[data-blue-focus]');
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  soundInput.hidden = localInputs;
  const inline = JSON.parse(get('[data-blue-embedded-images]')?.textContent || '[]');
  const images = ['[data-blue-hero]', '[data-blue-fish-photo]', '[data-blue-vent-photo]'].map((selector, index) => {
    if (!inline[index]) return get(selector);
    // Program-owned decoded images survive authored DOM projection updates across slides.
    const image = new window.Image();
    image.src = inline[index];
    return image;
  });
  const ocean = new DiveOcean(canvas, { heroImage: images[0], ventImage: images[2], reducedMotion: preference.matches });
  const fishRenderer = new DiveFish(fishCanvas, { image: images[1] });
  const soundRenderer = createDiveSound();
  const ACTION = 'blue-slides.action';
  const FACTS = 'blue-slides.world';
  const byId = new Map(items.map(item => [item.id, item]));
  const byKey = new Map(items.map(item => [item.key, item]));
  const confirmedStates = new Map();
  const formalVent = Boolean(byKey.get('vent')?.states);
  const captions = {
    surface: '海面 · 情境影像', fish: '暮光带 · 观察模型', pressure: '深度与压力 · 定性场景',
    snow: '暗海 · 颗粒追踪', vent: '热液循环 · 过程示意', smoker: 'NOAA 档案 · 黑烟囱 · 约 3290 m',
    worms: 'NOAA 档案 · 管虫 · 约 2560 m', crossota: 'NOAA 档案 · Crossota · 约 3700 m',
    rov: 'NOAA 档案 · 潜器 · 4755 m', evidence: '潜航终点 · 组合航线',
  };
  const fates = ['eat', 'break', 'sink'];
  const clamp = (n, min = 0, max = 1) => Math.min(max, Math.max(min, n));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = n => { const t = clamp(n); return t * t * (3 - 2 * t); };
  const setText = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  const addData = (el, key, value) => { if (el.dataset[key] !== value) el.dataset[key] = value; };
  const stored = scope.state.get(FACTS);
  const fish = { angle: -.72, top: .58, belly: .12, ...stored?.fish };
  const renderedFish = { ...fish };
  const snow = { id: null, tracked: false, paused: false, choice: null, progress: 0, finished: false, ...stored?.snow };
  const vent = { step: 0, archive: false, ...(!formalVent && stored?.vent) };
  const journal = { fish: stored?.journal?.fish ?? null, snow: stored?.journal?.snow ?? [], plume: stored?.journal?.plume === true };
  let committed = byId.get(teacherController?.readLocation()) ?? items[0];
  let depth = committed.depth;
  let pressureDepth = byKey.get('pressure')?.depth ?? 1000;
  let pressureEdited = false;
  let travel = null;
  let queued = null;
  let readDepth = -1;
  let frame = 0;
  let lastTime;
  let active = true;
  let disposed = false;
  let pointer = null;
  let audio = false;
  let audioRequest = 0;
  let audioWanted = false;
  let archiveWasOpen = false;

  function snapshot() {
    return {
      key: committed.key, targetKey: travel?.to.key ?? committed.key, navigating: Boolean(travel),
      formalState: confirmedStates.get(committed.id) ?? null,
      depth: Math.round(depth), motionDuration: travel?.duration ?? 0, direction: travel?.direction ?? 1,
      fish: { ...fish }, snow: { ...snow, pixel: { x: canvas.clientWidth * .42, y: canvas.clientHeight * .28 } },
      vent: { ...vent }, journal: { fish: journal.fish, snow: [...journal.snow], plume: journal.plume },
      sound: audio, pressureDepth,
    };
  }

  function publish() {
    scope.state.set(FACTS, snapshot());
    fishInput.setAttribute('aria-valuenow', String(Math.round(fish.angle * 100)));
    fishInput.setAttribute('aria-valuetext', fish.angle < -.34 ? '侧视' : fish.angle < .56 ? '斜视' : '腹视');
    particleInput.setAttribute('aria-pressed', String(snow.tracked));
    soundInput.setAttribute('aria-pressed', String(audio));
    setText(soundInput, audio ? '音景：开' : '音景：关');
  }

  function motionFor(from, to) {
    const pair = [from.key, to.key];
    if (pair.includes('vent') && pair.includes('smoker')) return 1710;
    if (pair.includes('surface')) return 1190;
    if (pair.includes('fish')) return 1210;
    return clamp(890 + Math.abs(to.depth - depth) * .16, 970, 1470);
  }

  function startTravel(to, alreadyCommitted = false, from = committed) {
    const now = performance.now();
    const direction = Math.sign(items.indexOf(to) - items.indexOf(from)) || 1;
    travel = {
      from, to, initialDepth: depth, start: now, duration: preference.matches ? 0 : motionFor(from, to),
      direction, commitRequested: alreadyCommitted, confirmed: alreadyCommitted,
    };
    let entryAngle;
    if (to.key === 'fish' && from.key !== 'fish' && !journal.fish && Math.abs(fish.angle + .72) < .002) {
      entryAngle = from.key === 'surface' ? -.96 : -.18;
    }
    travel.entryAngle = entryAngle;
    if (to.key === 'vent') vent.archive = false;
    publish();
    if (!travel.duration && !alreadyCommitted) commit(travel);
    schedule();
  }

  function jump(key) {
    const target = byKey.get(key);
    if (!target) return;
    if (travel?.to === target) return;
    if (travel?.commitRequested && !travel.confirmed) { queued = target; return; }
    if (committed === target && !travel) return;
    if (committed === target && travel) {
      startTravel(target, true, travel.to);
      return;
    }
    startTravel(target);
  }

  function commit(route) {
    if (route.commitRequested || travel !== route) return;
    route.commitRequested = true;
    if (teacherController?.readLocation() === route.to.id) { onLocation(); return; }
    const targetStateId = confirmedStates.get(route.to.id);
    const action = { type: 'scene.go', sceneId: route.to.id, transition: { effect: 'none' }, ...(targetStateId && { targetStateId }) };
    void Promise.resolve(teacherController?.execute(action, scope.signal)).then(ok => {
      if (disposed || travel !== route) return;
      if (ok) onLocation();
      else {
        travel = null;
        depth = committed.depth;
        publish();
        schedule();
        useQueue();
      }
    }, error => {
      if (disposed || travel !== route) return;
      travel = null;
      depth = committed.depth;
      publish();
      schedule();
      useQueue();
      console.error('深蓝之下：正式导航未完成', error);
    });
  }

  function useQueue() {
    const next = queued;
    queued = null;
    if (next && next !== committed) startTravel(next);
  }

  function readFormalState(item) {
    if (!item.states || interactions?.currentSurfaceId() !== item.id) return false;
    const id = interactions.currentStateId();
    const state = Object.values(item.states).find(state => state.id === id);
    if (!state || confirmedStates.get(item.id) === id) return false;
    confirmedStates.set(item.id, id);
    if (item.key === 'vent') vent.step = state.phase;
    return true;
  }

  function onLocation() {
    const next = byId.get(teacherController?.readLocation());
    if (!next) return;
    const stateChanged = readFormalState(next);
    if (next === committed && travel?.to !== next) {
      if (stateChanged) { publish(); schedule(); }
      return;
    }
    const previous = committed;
    committed = next;
    if (travel?.to === next) {
      travel.confirmed = true;
      publish();
      schedule();
      return;
    }
    if (previous !== next) startTravel(next, true, previous);
  }

  function finishSnow() {
    snow.progress = 1;
    snow.finished = true;
    if (!journal.snow.includes(snow.choice)) journal.snow.push(snow.choice);
    soundRenderer.cue('record');
  }

  async function toggleSound() {
    const request = ++audioRequest;
    audioWanted = !audioWanted;
    let enabled = false;
    try { enabled = await soundRenderer.setEnabled(audioWanted && committed.key !== 'crossota'); } catch { /* Render remains available on devices without audio. */ }
    if (disposed || audioRequest !== request) return;
    audio = enabled;
    if (committed.key !== 'crossota') audioWanted = enabled;
    publish();
  }

  function act(input) {
    const value = input?.value;
    switch (input?.type) {
      case 'go': jump(input.key); return;
      case 'fish.angle': if (Number.isFinite(value)) fish.angle = clamp(value, -1, 1); break;
      case 'fish.top': if (Number.isFinite(value)) fish.top = clamp(value); break;
      case 'fish.belly': if (Number.isFinite(value)) fish.belly = clamp(value); break;
      case 'fish.record': journal.fish = { ...fish }; soundRenderer.cue('record'); break;
      case 'snow.lock':
        Object.assign(snow, { id: 'SN-01', tracked: true, paused: false, choice: null, progress: 0, finished: false });
        soundRenderer.cue('lock'); break;
      case 'snow.fate':
        if (!fates.includes(value)) return;
        Object.assign(snow, { id: 'SN-01', tracked: true, paused: false, choice: value, progress: 0, finished: false });
        if (preference.matches) finishSnow();
        break;
      case 'snow.pause': snow.paused = value === undefined ? !snow.paused : Boolean(value); break;
      case 'vent.step':
        if (formalVent) return;
        vent.step = clamp(Math.round(Number(value)), 0, 2); vent.archive = false; break;
      case 'vent.archive':
        if (byKey.has('smoker') && committed.key === 'vent') { soundRenderer.cue('match'); jump('smoker'); return; }
        if (formalVent) return;
        vent.archive = value === undefined ? !vent.archive : Boolean(value); vent.step = 2; break;
      case 'vent.record': journal.plume = true; soundRenderer.cue('record'); break;
      case 'pressure.depth':
        if (!Number.isFinite(value)) return;
        pressureDepth = clamp(value, 0, 4000);
        pressureEdited = true;
        break;
      case 'sound.toggle': void toggleSound(); return;
      default: return;
    }
    publish();
    schedule();
  }

  function renderOptics(route, phase, width, height) {
    if (!optic) return;
    const density = Math.min(window.devicePixelRatio || 1, 1.25);
    const pw = Math.round(width * density);
    const ph = Math.round(height * density);
    if (!pw || !ph) return;
    if (opticsCanvas.width !== pw || opticsCanvas.height !== ph) {
      opticsCanvas.width = pw;
      opticsCanvas.height = ph;
    }
    optic.setTransform(density, 0, 0, density, 0, 0);
    optic.clearRect(0, 0, width, height);
    if (!route || phase <= 0.07 || phase >= .94 || preference.matches) return;
    const hasSurface = route.from.key === 'surface' || route.to.key === 'surface';
    const hasSmoker = route.from.key === 'smoker' || route.to.key === 'smoker';
    if (hasSmoker) return;
    const progress = route.direction > 0 ? phase : 1 - phase;
    const impulse = Math.sin(Math.PI * phase) ** 2.2;
    const center = hasSurface ? height * (1.15 - 1.32 * ease(depth / 318)) : height * (1.1 - 1.22 * ease(progress));
    const extent = height * (hasSurface ? .125 : .085);
    const sy = canvas.height / height;
    for (let y = Math.max(0, Math.floor(center - extent)); y < Math.min(height, center + extent); y += 4) {
      const resonance = (1 - clamp(Math.abs(y - center) / extent)) ** 1.8;
      const offset = Math.sin(y * .119 + phase * 21) * impulse * resonance * (hasSurface ? 14 : 7);
      if (Math.abs(offset) < .25 || y + 5 > height) continue;
      optic.globalAlpha = resonance * impulse * .68;
      optic.drawImage(canvas, 0, y * sy, canvas.width, 4 * sy, offset, y, width, 4.2);
    }
    optic.globalAlpha = 1;
    if (center <= 0 || center >= height) return;
    const edge = optic.createLinearGradient(0, 0, width, 0);
    edge.addColorStop(0, '#9dd9c900');
    edge.addColorStop(.31, '#79c9c541');
    edge.addColorStop(.56, hasSurface ? '#e6fff3b0' : '#7adad055');
    edge.addColorStop(1, '#79c9c500');
    optic.lineWidth = hasSurface ? 1.5 : .75;
    optic.globalAlpha = impulse;
    optic.strokeStyle = edge;
    optic.beginPath();
    for (let x = 0; x <= width; x += 8) {
      const wave = Math.sin(x * .025 + phase * 16) * (hasSurface ? 5 : 1.8) + Math.sin(x * .071 - phase * 14) * 1.8;
      if (!x) optic.moveTo(x, center + wave);
      else optic.lineTo(x, center + wave);
    }
    optic.stroke();
    optic.globalAlpha = 1;
  }

  function render(now) {
    frame = 0;
    const elapsed = lastTime ? clamp((now - lastTime) / 1000, 0, .05) : 0;
    lastTime = now;
    const route = travel;
    const phase = route ? (route.duration ? clamp((now - route.start) / route.duration) : 1) : 1;
    if (route) {
      depth = mix(route.initialDepth, route.to.depth, ease(phase));
      if (!route.commitRequested && phase >= .45) commit(route);
    } else if (committed.key === 'pressure' && pressureEdited) {
      depth = pressureDepth;
    } else {
      depth = committed.depth;
    }
    const drawing = route && phase < .52 ? route.from : route?.to ?? committed;
    const snowAtStage = drawing.key === 'snow';
    if (committed.key === 'snow' && snow.choice && !snow.paused && !snow.finished && active) {
      snow.progress = clamp(snow.progress + elapsed / 2.8);
      if (snow.progress >= 1) { finishSnow(); publish(); }
    }
    const archive = route?.to.key === 'smoker' || (!route && committed.key === 'smoker') || (!route && committed.key === 'vent' && vent.archive);
    const mechanismStep = archive ? 2 : vent.step;
    const oceanScene = archive ? 'vent' : (snowAtStage ? 'snow' : drawing.scene);
    const inputEase = preference.matches ? 1 : 1 - Math.exp(-Math.max(.006, elapsed) * 20);
    for (const field of ['angle', 'top', 'belly']) renderedFish[field] = mix(renderedFish[field], fish[field], inputEase);
    const angle = Number.isFinite(route?.entryAngle) && !pointer && Math.abs(fish.angle + .72) < .002
      ? mix(route.entryAngle, renderedFish.angle, ease((phase - .27) / .73))
      : renderedFish.angle;
    ocean.render({
      active: oceanScene, depth, paused: !active || (snowAtStage && snow.paused), ventStep: mechanismStep,
      archive: archive ? 'vent' : null, light: renderedFish.top, diverAngle: angle,
      particleProgress: snow.progress, particleChoice: snow.choice, particleTracked: snow.tracked,
      transition: route ? { from: route.from.scene, to: route.to.scene, progress: phase } : null,
    });

    const departingFish = route?.from.key === 'fish' && route.to.key !== 'fish';
    const arrivingFish = route?.to.key === 'fish' && route.from.key !== 'fish';
    const fishPresence = arrivingFish ? ease((phase - .46) / .37) : departingFish ? 1 - ease((phase - .16) / .61) : (drawing.key === 'fish' ? 1 : 0);
    if (fishPresence > .002) {
      const approach = 1 - fishPresence;
      const x = arrivingFish ? 16 * approach : departingFish ? -24 * approach : 0;
      const y = route ? -route.direction * 68 * approach : 0;
      const twist = route ? route.direction * 7 * approach : 0;
      const scale = 1 - .26 * approach;
      fishCanvas.style.transform = `translate(${x.toFixed(2)}%,${y.toFixed(2)}%) rotate(${twist.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
      fishCanvas.style.opacity = String(Math.max(.18, fishPresence));
      const departingAngle = departingFish ? mix(angle, angle < 0 ? -.93 : -.72, approach * .71) : angle;
      fishRenderer.render({ angle: departingAngle, topLight: renderedFish.top, bellyLight: renderedFish.belly, active: true });
    } else {
      fishCanvas.style.opacity = '0';
      fishRenderer.render({ active: false });
    }
    renderOptics(route, phase, canvas.clientWidth, canvas.clientHeight);

    const depthInteger = Math.round(depth / 5) * 5;
    if (depthInteger !== readDepth) {
      readDepth = depthInteger;
      setText(depthMeter, `${String(depthInteger).padStart(4, '0')} m`);
      soundRenderer.setDepth(depthInteger);
    }
    const fullyArchive = archive && (ocean.archive?.reveal ?? 0) >= .998;
    const archiveLabel = archive && !fullyArchive ? '过程示意 → NOAA 档案' : null;
    const showDepth = committed.key !== 'evidence';
    const depthBadge = depthMeter.parentElement;
    if (depthBadge.hidden === showDepth) depthBadge.hidden = !showDepth;
    setText(caption, archiveLabel ?? (fullyArchive ? captions.smoker : captions[committed.key]) ?? '持续潜航');
    const restingFish = committed.key === 'fish' && (!route || phase > .78);
    fishInput.hidden = localInputs || !restingFish;
    focusText.hidden = !(restingFish || (snowAtStage && snow.tracked));
    if (restingFish) setText(focusText, `${fish.angle < -.34 ? '侧视' : fish.angle < .56 ? '斜视' : '腹视'} · 发光器官位置示意`);
    else if (snowAtStage && snow.tracked) setText(focusText, snow.paused ? 'SN-01 · 轨迹已暂停' : 'SN-01 · 同一颗粒');
    const point = ocean.particle;
    const selectable = Boolean(!localInputs && snowAtStage && committed.key === 'snow' && point.visible && !snow.choice);
    particleInput.hidden = !selectable;
    if (selectable) {
      const snap = value => `${Math.round(value / 4) * 4}px`;
      particleInput.style.left = snap(point.x);
      particleInput.style.top = snap(point.y);
    }

    addData(canvas, 'key', committed.key);
    addData(canvas, 'target', route?.to.key ?? committed.key);
    addData(canvas, 'phase', phase.toFixed(3));
    addData(canvas, 'depth', String(Math.round(depth)));
    addData(canvas, 'snowId', snow.id ?? '');
    addData(canvas, 'snowProgress', snow.progress.toFixed(3));
    addData(canvas, 'snowPaused', String(snow.paused));
    addData(canvas, 'archiveReveal', archive ? String(ocean.archive?.reveal ?? 0) : '0');
    addData(canvas, 'formalState', confirmedStates.get(committed.id) ?? '');
    addData(canvas, 'ventStep', String(vent.step));

    if (committed.key === 'crossota' && !archiveWasOpen) {
      archiveWasOpen = true;
      if (audio) void soundRenderer.setEnabled(false);
    } else if (committed.key !== 'crossota' && archiveWasOpen) {
      archiveWasOpen = false;
      if (audio && audioWanted) void soundRenderer.setEnabled(true);
    }
    if (route && phase >= 1 && route.confirmed && travel === route) {
      travel = null;
      publish();
      useQueue();
    }
    if (active && !preference.matches || travel && (!preference.matches || travel.confirmed)) schedule();
  }

  function schedule() {
    if (!frame && !disposed && !document.hidden) frame = window.requestAnimationFrame(render);
  }

  function activate(event) {
    const next = Boolean(event?.playing && event?.visible);
    if (next === active) return;
    active = next;
    lastTime = undefined;
    schedule();
  }

  function pointerDown(event) {
    if (event.button !== 0) return;
    pointer = { id: event.pointerId, x: event.clientX, angle: fish.angle };
    fishInput.setPointerCapture(event.pointerId);
  }

  function pointerMove(event) {
    if (!pointer || event.pointerId !== pointer.id) return;
    const travel = Math.max(72, canvas.getBoundingClientRect().width * .42);
    act({ type: 'fish.angle', value: pointer.angle + (event.clientX - pointer.x) * 2 / travel });
  }

  function pointerEnd() { pointer = null; }
  function angleKey(event) {
    const amounts = { ArrowLeft: -.09, ArrowDown: -.09, ArrowRight: .09, ArrowUp: .09, PageUp: .25, PageDown: -.25 };
    const next = event.key === 'Home' ? -1 : event.key === 'End' ? 1 : fish.angle + amounts[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    act({ type: 'fish.angle', value: next });
  }
  function adaptMotion(event) {
    ocean.reduced = event.matches;
    if (event.matches && travel) travel.duration = 0;
    if (event.matches && snow.choice && !snow.finished && !snow.paused) { finishSnow(); publish(); }
    schedule();
  }

  const listeners = [
    [fishInput, 'pointerdown', pointerDown], [fishInput, 'pointermove', pointerMove], [fishInput, 'pointerup', pointerEnd],
    [fishInput, 'pointercancel', pointerEnd], [fishInput, 'lostpointercapture', pointerEnd], [fishInput, 'keydown', angleKey],
    [particleInput, 'click', () => act({ type: 'snow.lock' })], [soundInput, 'click', () => { void toggleSound(); }],
    [document, 'visibilitychange', schedule], [preference, 'change', adaptMotion], ...images.map(image => [image, 'load', schedule]),
  ];
  for (const [target, name, handler] of listeners) target.addEventListener(name, handler);
  const resize = new window.ResizeObserver(schedule);
  resize.observe(canvas);
  teacherController?.subscribe(onLocation);
  scope.events.subscribe(ACTION, act);
  scope.events.subscribe('__runtime.activity', activate);
  const diagnostic = { read: snapshot };
  window.__blueSlidesWorld = diagnostic;
  readFormalState(committed);
  publish();
  schedule();
  return () => {
    disposed = true;
    if (window.__blueSlidesWorld === diagnostic) delete window.__blueSlidesWorld;
    window.cancelAnimationFrame(frame);
    for (const [target, name, handler] of listeners) target.removeEventListener(name, handler);
    resize.disconnect();
    soundRenderer.dispose();
    fishRenderer.destroy();
    ocean.destroy();
  };
}

export function buildWorldEnhancement({ items, localInputs = false }) {
  return `const items = ${JSON.stringify(items)};
const mountWorld = ${mountWorld.toString()};
function enhance(context) {
  const document = context.root.ownerDocument;
  const window = document.defaultView;
  const performance = window.performance;
  ${engineSource}
  const { DiveOcean, DiveFish, createDiveSound } = window;
  return mountWorld(context, items, { window, document, performance, DiveOcean, DiveFish, createDiveSound }, ${JSON.stringify(Boolean(localInputs))});
}
export default { document: 'web', mount(context) {
  const cleanup = enhance(context);
  return { update() {}, dispose() { cleanup?.(); } };
} };
`;
}

export function buildWorldInputHTML(kind) {
  const target = kind === 'fish'
    ? '<div data-blue-fish-input role="slider" tabindex="0" aria-label="旋转鱼的观察角度" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="-72"></div>'
    : kind === 'snow' ? '<button class="point" type="button" data-blue-particle aria-label="锁定这粒海洋雪" aria-pressed="false" hidden></button>'
      : '<button type="button" data-blue-sound aria-pressed="false">音景：关</button>';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>观测窗内直接操作</title><style>
  ${style}
  html,body{background:transparent}body{position:relative}
  [data-blue-fish-input]{position:absolute;inset:0;width:100%;height:100%;background:radial-gradient(ellipse at center,#c7f9ef03,#c7f9ef00 65%);}
  .point{left:42%;top:20%;}
  [data-blue-sound]{width:100%;height:100%;min-width:0;min-height:0;}
  </style><body>${target}<script>document.documentElement.dataset.blueLocalInput='ready'</script></body></html>`;
}

function mountInput({ root, scope }, kind) {
  const selector = kind === 'fish' ? '[data-blue-fish-input]' : kind === 'snow' ? '[data-blue-particle]' : '[data-blue-sound]';
  const target = root.querySelector(selector) ?? root.ownerDocument.querySelector(selector);
  if (!target) return () => {};
  const read = () => scope.state.get('blue-slides.world');
  const emit = (type, value) => scope.events.emit('blue-slides.action', value === undefined ? { type } : { type, value });
  let angle = -.72;
  let drag = null;
  function sync(state = read()) {
    if (kind === 'snow') {
      target.hidden = state?.key !== 'snow' || Boolean(state?.snow?.choice);
      target.setAttribute('aria-pressed', String(Boolean(state?.snow?.tracked)));
      if (state?.snow?.pixel) {
        target.style.left = `${state.snow.pixel.x}px`;
        target.style.top = `${state.snow.pixel.y - 92}px`;
      }
      return;
    }
    if (kind === 'sound') {
      target.setAttribute('aria-pressed', String(Boolean(state?.sound)));
      target.textContent = state?.sound ? '音景：开' : '音景：关';
      return;
    }
    if (Number.isFinite(state?.fish?.angle) && !drag) angle = state.fish.angle;
    target.setAttribute('aria-valuenow', String(Math.round(angle * 100)));
    target.setAttribute('aria-valuetext', angle < -.34 ? '侧视' : angle < .56 ? '斜视' : '腹视');
  }
  function setAngle(value) {
    angle = Math.max(-1, Math.min(1, value));
    emit('fish.angle', angle);
    sync();
  }
  function pointerDown(event) {
    if (event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, angle };
    target.setPointerCapture(event.pointerId);
  }
  function pointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const range = target.getBoundingClientRect().width * .45;
    if (range) setAngle(drag.angle + (event.clientX - drag.x) / range * 2);
  }
  function pointerEnd() { drag = null; }
  function keydown(event) {
    const steps = { ArrowLeft: -.09, ArrowDown: -.09, ArrowRight: .09, ArrowUp: .09, PageUp: .25, PageDown: -.25 };
    const value = event.key === 'Home' ? -1 : event.key === 'End' ? 1 : angle + steps[event.key];
    if (!Number.isFinite(value)) return;
    event.preventDefault();
    // After committing the local value, remote world state is the sole owner.
    angle = Math.max(-1, Math.min(1, value));
    emit('fish.angle', angle);
  }
  const listeners = kind === 'fish' ? [
    ['pointerdown', pointerDown], ['pointermove', pointerMove], ['pointerup', pointerEnd],
    ['pointercancel', pointerEnd], ['lostpointercapture', pointerEnd], ['keydown', keydown],
  ] : [['click', () => emit(kind === 'snow' ? 'snow.lock' : 'sound.toggle')]];
  for (const [name, handler] of listeners) target.addEventListener(name, handler);
  scope.state.subscribe('blue-slides.world', sync);
  sync();
  return () => { for (const [name, handler] of listeners) target.removeEventListener(name, handler); };
}

export function buildWorldInputEnhancement(kind) {
  return `const mountInput = ${mountInput.toString()};
export default { document: 'web', mount(context) {
  const cleanup = mountInput(context, ${JSON.stringify(kind)});
  return { update() {}, dispose: cleanup };
} };
`;
}
