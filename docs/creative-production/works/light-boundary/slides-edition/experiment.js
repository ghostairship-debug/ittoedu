const slides = /* __SLIDES__ */ {};
const variants = /* __VARIANTS__ */ {};
const names = Object.keys(slides);
const media = matchMedia('(prefers-reduced-motion: reduce)');
const find = id => document.getElementById(id);
const ui = Object.fromEntries([
  'optical-runtime', 'cover-panel', 'lab-panel', 'record-panel', 'optical-bench', 'optical-transition', 'start', 'back',
  'advance', 'replay', 'fire', 'result', 'hint', 'incidence', 'critical', 'critical-label', 'ghost-key', 'solid-key', 'aim-guide',
  'aim', 'height', 'fluid', 'aim-field', 'height-field', 'fluid-field', 'aim-value', 'height-value', 'fluid-value',
  'sound', 'reset', 'dry-print', 'wet-print', 'record-summary', 'return',
  'applications-panel', 'fibre-plot', 'to-applications', 'application-return',
].map(id => [id, find(id)]));
const root = ui['optical-runtime'];
const benchCanvas = ui['optical-bench'];
const ctx = benchCanvas.getContext('2d', { alpha: false });
const swatch = ui['optical-transition'];
const swapContext = swatch.getContext('2d');
const toggleFibre = makeFibreExhibit(ui['fibre-plot']);
world.height = 524;
root.dataset.runtimeId = `optics-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
root.dataset.transition = 'idle';
root.dataset.coverage = '0';

const initial = () => ({
  act: 'cover', aim: -58, y: 443, realAim: -58, realY: 443, reflected: false, touched: false, dry: null, wet: null,
  fluid: 0, liquidMotion: null, lastWet: false, viewedContact: -1000,
  comparison: null, lastComparisonId: null, alternatePose: null,
  pulse: null, photo: null, shot: null, drag: null, travel: null, fixturesAt: 0, hadFixtures: false, audio: false,
});
const state = initial();
let nav;
let frame = 0;
let lastTime = 0;
let soundEngine;

function set(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function buttonLabel(button, value) {
  if (button.firstChild.nodeValue !== value) button.firstChild.nodeValue = value;
}

function labScene(scene = state.act) {
  return scene === 'seek' || scene === 'expose' || scene === 'compare';
}

function canReroute() {
  return state.act === 'compare' && state.comparison === 'openCompare';
}

function tone(shot) {
  if (!state.audio) return;
  try {
    soundEngine ??= new AudioContext();
    void soundEngine.resume().catch(() => {});
    const time = soundEngine.currentTime;
    const volume = soundEngine.createGain();
    volume.gain.setValueAtTime(.0001, time);
    volume.gain.exponentialRampToValueAtTime(.037, time + .01);
    volume.gain.exponentialRampToValueAtTime(.0001, time + .32);
    volume.connect(soundEngine.destination);
    const pitches = shot === 'hit' ? [601, 937, 1353] : shot === 'wet' ? [425, 753] : [282];
    for (const pitch of pitches) {
      const note = soundEngine.createOscillator();
      note.frequency.setValueAtTime(pitch, time);
      note.frequency.exponentialRampToValueAtTime(pitch * .87, time + .27);
      note.connect(volume);
      note.start(time);
      note.stop(time + .33);
    }
  } catch { /* Optical feedback remains available. */ }
}

function ease(t) {
  return (t = clamp(t, 0, 1)) * t * (3 - 2 * t);
}

function dryContact() {
  return state.dry?.trace.events.find(event => event.type === 'tir');
}

function wetGuide() {
  const target = dryContact();
  if (!target) return null;
  const left = clamp(target.x - opticalLiquid.width * .54, glass.x, glass.x + glass.w - opticalLiquid.width);
  return {
    left, targetX: target.x, x: left + opticalLiquid.width * state.fluid,
    y: target.y + (target.side === 'top' ? -17 : 17), side: target.side,
    threshold: (target.x - left) / opticalLiquid.width,
  };
}

function liquidRegion() {
  const guide = wetGuide();
  if (!guide || state.fluid <= 0) return null;
  return {
    left: guide.left, right: guide.x, side: guide.side,
    depth: opticalLiquid.depth * (.30 + .70 * Math.min(1, state.fluid * 1.62)),
  };
}

function setFluid(value) {
  state.fluid = clamp(value, 0, 1);
  ui.fluid.value = Math.round(state.fluid * 1000);
  set(ui['fluid-value'], `${Math.round(state.fluid * 100)}%`);
}

function showPose(pose) {
  if (!pose) return;
  state.aim = state.realAim = pose.aim;
  state.y = state.realY = pose.y;
  state.photo = state.shot = null;
  refreshInputs();
}

function fixturesAt(time) {
  if (!['expose', 'compare'].includes(state.act)) return 0;
  if (state.act === 'compare' || state.hadFixtures || media.matches) return 1;
  return ease((time - state.fixturesAt) / 870);
}

function updateCamera(time, trace) {
  const camera = { x: world.centerX, y: world.centerY, zoom: 1 };
  if (media.matches) return camera;
  const motion = state.travel;
  if (motion?.kind === 'prism' && state.act === 'seek') {
    const contact = trace.first ?? { x: 454, y: 230 };
    const focus = motion.direction > 0 ? motion.coverage : 1 - motion.coverage;
    camera.x += (contact.x - 590) * focus;
    camera.y += (contact.y - camera.y) * focus * .70;
    camera.zoom += .90 * focus;
  }
  if (motion?.kind === 'liquid' || state.liquidMotion) {
    const contact = dryContact();
    if (!contact) return camera;
    const focus = motion ? motion.coverage : Math.sin(Math.PI * clamp((time - state.liquidMotion.at) / state.liquidMotion.duration, 0, 1)) ** 2;
    camera.x += (contact.x - camera.x) * focus * .50;
    camera.y += (contact.y - camera.y) * focus * .40;
    camera.zoom += .34 * focus;
  }
  return camera;
}

function schedule() {
  if (!frame && labScene()) frame = requestAnimationFrame(draw);
}

function draw(time) {
  frame = 0;
  if (!labScene()) return;
  const dt = lastTime ? clamp(time - lastTime, 1, 47) : 16;
  lastTime = time;
  if (state.liquidMotion) {
    const fraction = clamp((time - state.liquidMotion.at) / state.liquidMotion.duration, 0, 1);
    setFluid(ease(fraction));
    if (fraction >= 1) state.liquidMotion = null;
  }
  const follow = media.matches || state.travel ? 1 : 1 - Math.exp(-dt / 33);
  state.realAim += (state.aim - state.realAim) * follow;
  state.realY += (state.y - state.realY) * follow;
  if (Math.abs(state.realAim - state.aim) < .02) state.realAim = state.aim;
  if (Math.abs(state.realY - state.y) < .04) state.realY = state.y;
  const fixtures = fixturesAt(time);
  const fill = state.act === 'compare' || state.travel?.kind === 'liquid';
  const bath = fill ? liquidRegion() : null;
  const trace = traceOptics(state.realAim, state.realY, fixtures > .98 ? 1 : 0, bath);
  const contact = trace.first;
  if (state.act === 'seek' && contact?.type === 'tir' && contact.angle > contact.critical + .16) state.reflected = true;
  root.dataset.contact = contact?.wet ? 'wet' : contact?.type ?? 'none';
  if (fill) observeBoundary(trace, bath, time);
  const pulse = pulsePoint(time);
  const dryTrace = state.act === 'compare' && (contact?.wet || canReroute() || state.wet && state.fluid > 0) ? state.dry?.trace : null;
  const aimable = !state.travel && !state.pulse && (state.act !== 'compare' || canReroute());
  const age = (time - state.viewedContact) / 420;
  renderBench(benchCanvas, ctx, {
    t: media.matches ? 0 : time, aim: state.realAim, sourceY: state.realY, trace, fixtures, bath, hit: state.photo,
    camera: updateCamera(time, trace), pulse, ghost: dryTrace, aimable, movable: aimable && state.act !== 'seek',
    contactPulse: !media.matches && age >= 0 && age < 1 ? age : null,
    fluidGuide: state.act === 'compare' ? wetGuide() : null,
  });
  reflectUi(trace, fixtures, Boolean(dryTrace), aimable);
  const settling = state.realAim !== state.aim || state.realY !== state.y || state.liquidMotion || state.travel || state.pulse
    || fixtures > 0 && fixtures < 1 || state.act === 'expose' && fixtures === 0 || state.photo && time - state.photo.time < 740 || age < 1;
  if (settling) schedule();
}

function observeBoundary(trace, bath, time) {
  const wetNow = !!trace.first?.wet;
  if (wetNow && !state.lastWet) {
    state.viewedContact = time;
    tone('wet');
  }
  state.lastWet = wetNow;
  if (!wetNow || canReroute()) return;
  if (!state.wet || state.wet.advance <= state.fluid) state.wet = { trace, bath, advance: state.fluid };
}

function refreshInputs() {
  ui.aim.value = state.aim;
  ui.height.value = state.y;
  set(ui['aim-value'], `${state.aim.toFixed(1)}°`);
  set(ui['height-value'], `${Math.round((state.y - 384) / 118 * 100)}%`);
}

function renderRecord() {
  if (!state.dry || !state.wet) {
    set(ui['record-summary'], '先完成一次曝光和浸润，再查看你的两份观测印样。');
    return;
  }
  const { trace, aim, y } = state.dry;
  set(ui['record-summary'], `你以 ${trace.first.angle.toFixed(1)}° 射向长边。空气边界发生全反射。换成浸润液后，临界角升高，同一角度出现漏光。`);
  renderPrint(ui['dry-print'], trace, aim, y, null);
  renderPrint(ui['wet-print'], state.wet.trace, aim, y, state.wet.bath);
}

function readVariant(snapshot, sceneId) {
  const scene = snapshot.scenes.find(item => item.id === sceneId);
  const step = snapshot.progress?.stepIndex ?? 0;
  return scene?.targets?.filter(item => item.kind === 'state')[step - 1]?.id;
}

function syncApplication(snapshot) {
  const active = variants.screen && readVariant(snapshot, slides.applications) === variants.screen ? 'screen' : 'fibre';
  root.dataset.application = active;
  ui['fibre-plot'].hidden = active !== 'fibre';
  toggleFibre(active === 'fibre');
}

function syncComparison(snapshot) {
  const selected = readVariant(snapshot, slides.compare);
  const mode = selected && selected === variants.openCompare ? 'openCompare' : 'fixedCompare';
  if (state.comparison === mode) return;
  if (canReroute()) state.alternatePose = { aim: state.aim, y: state.y };
  state.comparison = mode;
  state.lastComparisonId = selected ?? variants.fixedCompare;
  state.pulse = state.drag = null;
  benchCanvas.classList.remove('grabbed');
  root.dataset.comparison = mode;
  if (canReroute()) {
    state.liquidMotion = null;
    showPose(state.alternatePose);
  } else showPose(state.dry);
  schedule();
}

function surfaceChanged(scene) {
  if (scene === state.act || !scene) return;
  const prior = state.act;
  state.act = scene;
  state.drag = null;
  state.pulse = null;
  state.liquidMotion = null;
  root.dataset.scene = scene;
  ui['cover-panel'].hidden = scene !== 'cover';
  ui['lab-panel'].hidden = !labScene(scene);
  ui['record-panel'].hidden = scene !== 'record';
  ui['applications-panel'].hidden = scene !== 'applications';
  if (scene !== 'compare') {
    state.comparison = null;
    delete root.dataset.comparison;
  }
  if (scene !== 'applications') {
    toggleFibre(false);
    ui['fibre-plot'].hidden = true;
    delete root.dataset.application;
  }
  if (scene === 'record') renderRecord();
  if (scene === 'expose') {
    state.hadFixtures = prior === 'compare' || prior === 'record';
    state.fixturesAt = performance.now();
    state.shot = state.photo = null;
  }
  if (scene === 'seek' || scene === 'compare') state.shot = state.photo = null;
  lastTime = 0;
  schedule();
}

function syncLocation() {
  if (!nav) return;
  const sceneId = nav.readLocation();
  const name = names.find(key => slides[key] === sceneId);
  surfaceChanged(name);
  if (name === 'applications') syncApplication(nav.read());
  if (name === 'compare') syncComparison(nav.read());
}

function reflectUi(trace, fixtures, ghost, aimable) {
  const act = state.act;
  const comparing = act === 'compare';
  const exposure = act === 'expose';
  const reroute = canReroute();
  const hit = trace.first;
  const busy = Boolean(state.travel?.committing || state.pulse);
  set(ui.incidence, hit ? `${hit.angle.toFixed(1)}°` : '—');
  set(ui.critical, `${(hit?.critical ?? 41.81).toFixed(1)}°`);
  set(ui['critical-label'], hit?.wet ? '临界角 · 浸润液' : '临界角 · 空气');
  ui.incidence.classList.toggle('leak', hit?.type === 'split');
  set(ui['solid-key'], comparing && state.fluid > 0 ? '浸润液 · 玻璃光导' : '玻璃光导');
  ui['ghost-key'].hidden = !ghost;
  ui['aim-guide'].hidden = act !== 'seek' || state.touched || !aimable;
  const aimPointScreen = screenPoint(aimPoint(state.realAim, state.realY));
  ui['aim-guide'].style.left = `${clamp(aimPointScreen.x, 52, view.width - 52)}px`;
  ui['aim-guide'].style.top = `${clamp(aimPointScreen.y - 48, 55, view.height - 40)}px`;
  ui['aim-field'].hidden = comparing && !reroute;
  ui['height-field'].hidden = act === 'seek' || comparing && !reroute;
  ui['fluid-field'].hidden = !comparing || !state.dry;
  ui.aim.disabled = ui.height.disabled = ui.fluid.disabled = busy;
  ui.fire.hidden = !exposure && !reroute;
  ui.fire.disabled = busy || fixtures < .98;
  ui.replay.hidden = !comparing || !state.dry;
  ui.replay.disabled = busy;
  buttonLabel(ui.advance, act === 'seek' ? '装入挡片 ' : exposure ? '沿反射点加液 ' : '查看观测记录 ');
  ui.advance.disabled = busy || (act === 'seek' ? !state.reflected : exposure ? !state.dry : !state.wet);
  ui.advance.hidden = !slides[names[names.indexOf(act) + 1]];
  root.dataset.result = state.shot?.kind ?? (hit?.wet ? 'wet' : hit?.type ?? 'none');
  let result, hint;
  if (state.pulse) {
    result = '脉冲沿这次设定的光路行进。'; hint = '观察光在哪里停住，或者落到哪里。';
  } else if (state.shot?.kind === 'hit') {
    result = '感光板留下了这次的落点。'; hint = exposure ? '下一幕只改变这次反射点接触的介质。' : '新光路再次命中了感光板。';
  } else if (state.shot?.kind === 'blocked') {
    result = '光停在挡片上。'; hint = '让光先撞到长边，从挡片上方或下方绕过去。';
  } else if (state.shot?.kind === 'leak') {
    result = '光从长边漏出。'; hint = '让光更贴着长边走。';
  } else if (state.shot?.kind === 'miss') {
    result = '光从端面出来，落在感光板外。'; hint = '微调方向，或上下移动发射器。';
  } else if (act === 'seek') {
    if (hit?.type === 'tir') { result = '长边漏光消失。这里发生了全反射。'; hint = '入射角已大于空气界面的临界角。'; }
    else if (hit) { result = '一部分光从长边漏出。'; hint = '拖动亮环，让光更贴着长边走。'; }
    else { result = '光直达端面。'; hint = '让它先碰到玻璃的一条长边。'; }
  } else if (exposure) {
    if (fixtures < .98) { result = '挡片沿导轨进入光路。'; hint = '发射器保留上一幕的位置和方向。'; }
    else if (trace.ready) { result = '光已对准感光板。'; hint = '按下曝光，记住这次落点。'; }
    else if (trace.events.some(event => event.type === 'blocked')) { result = '直路被挡住。'; hint = '通过反射绕过挡片。'; }
    else { result = '先找到一条到达感光板的路线。'; hint = '可把发射器放在中间高度，再试 ±18.5° 附近。'; }
  } else if (!state.dry) {
    result = '还没有可以比较的曝光。'; hint = '返回「送达」并命中感光板，继续同一束光的实验。';
  } else if (hit?.wet) {
    result = '浸润液覆盖反射点，部分光从这里漏出。'; hint = '虚线是同一角度的干态光路。';
  } else if (reroute && trace.ready) {
    result = '新光路绕过了湿区，已经对准感光板。'; hint = '按下曝光，观察这条路线的落点。';
  } else if (reroute) {
    result = '这条光路避开了液体。'; hint = '再曝光一次，或恢复原角度继续比较。';
  } else {
    result = '反射点仍在空气界面上。'; hint = '往返拖动琥珀色亮环，直到浸润前沿跨过反射点。';
  }
  set(ui.result, result);
  set(ui.hint, hint);
}

function classify(trace) {
  if (trace.ready) return 'hit';
  if (trace.events.some(event => event.type === 'blocked')) return 'blocked';
  return trace.leakingPower > .26 ? 'leak' : 'miss';
}

function pulseSegments(shot) {
  const { trace, kind } = shot;
  const target = kind === 'leak' ? trace.rays.filter(ray => ray.kind === 'escape' || ray.kind === 'water').sort((a, b) => b.power - a.power)[0] : trace.receiver.branch;
  const index = target ? trace.main.findIndex(ray => Math.hypot(ray.x2 - target.x1, ray.y2 - target.y1) < .2) : -1;
  const segments = index >= 0 ? [...trace.main.slice(0, index + 1), target] : trace.main;
  const path = [];
  let distance = 0;
  for (const ray of segments) {
    const length = Math.hypot(ray.x2 - ray.x1, ray.y2 - ray.y1);
    if (length > .005) { path.push({ ray, length, start: distance }); distance += length; }
  }
  return { path, distance };
}

function shoot() {
  if (state.travel || ui.fire.disabled || ui.fire.hidden) return;
  const shot = { aim: state.aim, y: state.y, trace: traceOptics(state.aim, state.y, 1, state.act === 'compare' ? liquidRegion() : null) };
  shot.kind = classify(shot.trace);
  state.realAim = state.aim;
  state.realY = state.y;
  state.shot = state.photo = null;
  const motion = pulseSegments(shot);
  if (media.matches || !motion.distance) completeShot(shot, performance.now());
  else state.pulse = { shot, ...motion, start: performance.now(), duration: clamp(motion.distance / 1.1, 530, 1610) };
  schedule();
}

function completeShot(shot, time) {
  state.shot = shot;
  state.pulse = null;
  if (shot.kind === 'hit') {
    if (state.act === 'expose') {
      state.dry = shot;
      state.wet = null;
      state.lastWet = false;
      state.alternatePose = null;
      state.lastComparisonId = null;
      setFluid(0);
    }
    state.photo = { y: shot.trace.receiver.y, time: media.matches ? -1000 : time };
  }
  tone(shot.kind);
}

function pulsePoint(time) {
  const pulse = state.pulse;
  if (!pulse) return null;
  const age = clamp((time - pulse.start) / pulse.duration, 0, 1);
  if (age >= 1) { completeShot(pulse.shot, time); return null; }
  const trail = [];
  for (let i = 0; i < 12; i++) {
    const distance = Math.max(0, pulse.distance * age - (11 - i) * 11);
    const { start, length, ray } = pulse.path.find(segment => segment.start + segment.length >= distance) ?? pulse.path.at(-1);
    const amount = clamp((distance - start) / length, 0, 1);
    trail.push({ x: ray.x1 + (ray.x2 - ray.x1) * amount, y: ray.y1 + (ray.y2 - ray.y1) * amount });
  }
  return { trail, current: trail.at(-1) };
}

function altered(aim, y) {
  if (state.travel || state.pulse || state.act === 'compare' && !canReroute()) return;
  state.aim = Math.round(clamp(aim, -68, 68) * 10) / 10;
  state.y = Math.round(clamp(y, 384, 502));
  if (canReroute()) state.alternatePose = { aim: state.aim, y: state.y };
  state.touched = true;
  state.shot = state.photo = null;
  refreshInputs();
  schedule();
}

function moveFluid(amount) {
  if (state.travel || state.pulse || !state.dry) return;
  state.liquidMotion = null;
  state.shot = state.photo = null;
  setFluid(amount);
  schedule();
}

function hitHandle(event) {
  const at = benchPoint(benchCanvas, event);
  const radius = event.pointerType === 'touch' ? 30 : 23;
  if (state.act === 'compare') {
    const guide = wetGuide();
    if (guide && Math.hypot(guide.x - at.x, guide.y - at.y) * view.scale < radius) return 'liquid';
    if (!canReroute()) return null;
  }
  const handle = aimPoint(state.realAim, state.realY);
  if (Math.hypot(handle.x - at.x, handle.y - at.y) * view.scale < radius) return 'aim';
  if (state.act !== 'seek' && Math.hypot(bench.sourceX - 87 - at.x, state.realY - at.y) * view.scale < radius) return 'height';
  return null;
}

benchCanvas.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || state.travel || state.pulse) return;
  const kind = hitHandle(event);
  if (!kind) return;
  event.preventDefault();
  const at = benchPoint(benchCanvas, event);
  state.drag = { kind, id: event.pointerId, anchor: at, height: state.y, fluid: state.fluid };
  if (kind === 'liquid') state.liquidMotion = null;
  if (kind === 'aim') state.touched = true;
  benchCanvas.classList.add('grabbed');
  benchCanvas.setPointerCapture(event.pointerId);
  schedule();
});
benchCanvas.addEventListener('pointermove', event => {
  const drag = state.drag;
  if (drag?.id !== event.pointerId) return;
  const at = benchPoint(benchCanvas, event);
  if (drag.kind === 'aim') altered(toDegrees(Math.atan2(at.y - state.realY, Math.max(22, at.x - bench.sourceX))), state.y);
  else if (drag.kind === 'height') altered(state.aim, drag.height + at.y - drag.anchor.y);
  else moveFluid(drag.fluid + (at.x - drag.anchor.x) / opticalLiquid.width);
});
for (const name of ['pointercancel', 'pointerup', 'lostpointercapture']) {
  benchCanvas.addEventListener(name, event => {
    if (state.drag?.id !== event.pointerId) return;
    state.drag = null;
    benchCanvas.classList.remove('grabbed');
  });
}

function wipeAnimation(motion, from, to, milliseconds, onPosition) {
  return new Promise(resolve => {
    const start = performance.now();
    function phase(time) {
      const position = clamp((time - start) / milliseconds, 0, 1);
      motion.coverage = from + (to - from) * ease(position);
      root.dataset.coverage = motion.coverage.toFixed(3);
      onPosition?.(position);
      paintTransition(swatch, swapContext, motion.coverage, motion.direction, motion.kind);
      schedule();
      if (position === 1) resolve();
      else requestAnimationFrame(phase);
    }
    requestAnimationFrame(phase);
  });
}

const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

async function swap(next) {
  if (!nav || !slides[next] || next === state.act || state.travel || state.pulse) return;
  const from = state.act;
  const a = names.indexOf(from), b = names.indexOf(next);
  const material = ['prism', 'shutter', 'liquid', 'paper', 'applications'][Math.min(a, b)] ?? 'prism';
  const motion = { direction: b > a ? 1 : -1, kind: material, coverage: 0, committing: false };
  const bringingLiquid = from === 'expose' && next === 'compare' && state.dry;
  const drainingLiquid = from === 'compare' && next === 'expose' && state.dry;
  const fluidBefore = state.fluid;
  const dryApproach = () => bringingLiquid ? wetGuide().threshold : state.fluid;
  if (bringingLiquid) { showPose(state.dry); setFluid(0); state.lastWet = false; }
  const compareTarget = next === 'compare' ? (from === 'record' ? state.lastComparisonId : null) ?? variants.fixedCompare : null;
  state.travel = motion;
  state.drag = null;
  state.liquidMotion = null;
  root.classList.add('is-moving');
  root.dataset.motion = material;
  let didNavigate = false;
  try {
    if (!media.matches) {
      swatch.hidden = false;
      root.dataset.transition = 'closing';
      await wipeAnimation(motion, 0, 1, material === 'liquid' ? 910 : material === 'applications' ? 370 : 520, t => {
        if (bringingLiquid) setFluid(dryApproach() * ease(t));
        if (drainingLiquid) setFluid(fluidBefore * (1 - ease(t) * .5));
      });
    }
    if (bringingLiquid) setFluid(media.matches ? 1 : Math.min(1, dryApproach() + .025));
    root.dataset.transition = 'covered';
    root.dataset.coverage = media.matches ? '0' : '1';
    motion.committing = true;
    didNavigate = await nav.execute({
      type: 'scene.go', sceneId: slides[next], transition: { effect: 'none' },
      ...(compareTarget ? { targetStateId: compareTarget } : {}),
    });
    syncLocation();
    await afterPaint();
    root.dataset.lastCommit = state.act === next ? next : from;
    if (drainingLiquid && state.act === next) setFluid(0);
    if (bringingLiquid && state.act !== next) setFluid(fluidBefore);
    if (!media.matches) {
      root.dataset.transition = 'opening';
      const startFluid = state.fluid;
      await wipeAnimation(motion, 1, 0, material === 'liquid' ? 1210 : material === 'applications' ? 490 : 720, t => {
        if (bringingLiquid && state.act === next) setFluid(startFluid + (1 - startFluid) * ease(t));
      });
    }
  } catch (error) {
    console.error('光学实验导航失败', error);
  } finally {
    state.travel = null;
    swatch.hidden = true;
    root.classList.remove('is-moving');
    root.dataset.coverage = '0';
    root.dataset.transition = 'idle';
    if (didNavigate && state.act === next) {
      const forward = state.act === 'applications' ? ui['application-return']
        : state.act === 'record' ? ui['to-applications'].hidden ? ui.return : ui['to-applications']
        : state.act === 'cover' ? ui.start : ui.back;
      forward.focus({ preventScroll: true });
    }
    schedule();
  }
}

ui.aim.addEventListener('input', () => altered(ui.aim.valueAsNumber, state.y));
ui.height.addEventListener('input', () => altered(state.aim, ui.height.valueAsNumber));
ui.fluid.addEventListener('input', () => moveFluid(ui.fluid.valueAsNumber / 1000));
ui.start.addEventListener('click', () => void swap('seek'));
ui.advance.addEventListener('click', () => void swap(names[names.indexOf(state.act) + 1]));
ui.back.addEventListener('click', () => void swap(names[names.indexOf(state.act) - 1]));
ui.return.addEventListener('click', () => void swap('compare'));
ui['to-applications'].hidden = !slides.applications;
ui['to-applications'].addEventListener('click', () => void swap('applications'));
ui['application-return'].addEventListener('click', () => void swap('record'));
ui.fire.addEventListener('click', shoot);
ui.replay.addEventListener('click', async () => {
  if (state.travel || state.pulse || !state.dry) return;
  if (canReroute()) {
    await nav.execute({ type: 'scene.go', sceneId: slides.compare, targetStateId: variants.fixedCompare, transition: { effect: 'none' } });
    syncLocation();
    if (state.act !== 'compare' || canReroute()) return;
  }
  showPose(state.dry);
  state.lastWet = false;
  setFluid(media.matches ? 1 : 0);
  state.liquidMotion = media.matches ? null : { at: performance.now(), duration: 1920 };
  schedule();
});
ui.sound.addEventListener('click', () => {
  state.audio = !state.audio;
  ui.sound.setAttribute('aria-pressed', String(state.audio));
  set(ui.sound, state.audio ? '音效开' : '音效关');
  tone('wet');
});
ui.reset.addEventListener('click', () => {
  if (state.travel || state.pulse) return;
  Object.assign(state, initial(), { act: state.act, audio: state.audio });
  setFluid(0);
  refreshInputs();
  if (state.act !== 'seek') void swap('seek');
  else schedule();
});
new ResizeObserver(schedule).observe(benchCanvas);
media.addEventListener('change', schedule);
refreshInputs();

if (window.courseNavigationReady) {
  window.courseNavigationReady.then(navigation => {
    nav = navigation;
    nav.subscribe(syncLocation);
    syncLocation();
    ui.start.disabled = !slides.seek;
  }).catch(error => console.error('未连接正式 Slides 导航', error));
}
