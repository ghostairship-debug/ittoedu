const get = id => document.getElementById(id);
const ui = Object.fromEntries([
  'home', 'steps', 'sound', 'cover', 'start', 'lab', 'lab-title', 'instructions', 'readings', 'incidence', 'critical-label',
  'critical', 'scene', 'glass', 'medium', 'ghost-key', 'impact', 'drag-hint', 'result', 'explain', 'fire', 'replay', 'advance',
  'aim-control', 'height-control', 'fluid-control', 'aim', 'height', 'fluid', 'aim-output', 'height-output', 'fluid-output',
  'lock', 'reset', 'record', 'record-title', 'record-summary', 'dry-print', 'wet-print', 'return',
].map(id => [id, get(id)]));
const context = ui.glass.getContext('2d', { alpha: false });
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const empty = () => ({
  step: 'cover', aim: -58, sourceY: 443, actualAim: -58, actualY: 443, dry: null, hit: null, shot: null, pulse: null,
  stageAt: 0, fluid: 0, waterMotion: null, contactAt: -1000, wetOnce: false, observed: null, unlocked: false, wasCovered: false,
  learned: false, touched: false, drag: null, benchWasReady: false, sound: false,
});
const state = empty();
const chapters = {
  seek: { title: '让光留在玻璃里', prompt: '拖动亮环，找出光在什么角度停止漏出。' },
  expose: { title: '把光送到感光板', prompt: '让光沿长边反射，绕过挡片后再曝光。' },
  compare: { title: '只换掉那条边界', prompt: '拖动琥珀色亮环，观察液体经过你刚才的反射点。' },
};
const order = ['seek', 'expose', 'compare'];
let frameId = 0;
let previousFrame = 0;
let audioContext;

function set(node, string) {
  if (node.textContent !== string) node.textContent = string;
}

function describe(title, text) {
  set(ui.result, title);
  set(ui.explain, text);
}

function label(button, text) {
  if (button.firstChild.nodeValue !== text) button.firstChild.nodeValue = text;
}

function ease(x) {
  return 1 - (1 - clamp(x, 0, 1)) ** 3;
}

function tone(kind) {
  if (!state.sound) return;
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    void audioContext.resume().catch(() => {});
    const start = audioContext.currentTime;
    const gain = audioContext.createGain();
    gain.gain.setValueAtTime(.0001, start);
    gain.gain.exponentialRampToValueAtTime(kind === 'hit' ? .065 : .035, start + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, start + .46);
    gain.connect(audioContext.destination);
    const voices = kind === 'hit' ? [629, 947, 1381] : kind === 'wet' ? [419, 743] : [281];
    for (const pitch of voices) {
      const oscillator = audioContext.createOscillator();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(pitch, start);
      oscillator.frequency.exponentialRampToValueAtTime(pitch * .85, start + .41);
      oscillator.connect(gain);
      oscillator.start(start);
      oscillator.stop(start + .47);
    }
  } catch { /* The visual result is sufficient when audio is unavailable. */ }
}

function schedule() {
  if (!frameId && chapters[state.step]) frameId = requestAnimationFrame(draw);
}

function contactFor(dry) {
  return dry?.trace.events.find(event => event.type === 'tir');
}

function fluidFor(amount) {
  const contact = contactFor(state.dry);
  if (!contact || amount <= 0) return null;
  const { left } = fluidGuide();
  return { side: contact.side, left, right: left + opticalLiquid.width * amount, depth: opticalLiquid.depth * (.29 + .71 * Math.min(1, amount * 1.62)) };
}

function fluidGuide() {
  const contact = contactFor(state.dry);
  const min = glass.x;
  const max = glass.x + glass.w;
  const left = clamp(contact.x - opticalLiquid.width * .54, min, max - opticalLiquid.width);
  const y = contact.side === 'top' ? glass.y - 14 : glass.y + glass.h + 14;
  return { left, x: left + state.fluid * opticalLiquid.width, y, targetX: contact.x };
}

function requestFluid(target, length = 1940) {
  if (reduced.matches) {
    state.fluid = target;
    state.waterMotion = null;
  } else {
    state.waterMotion = { from: state.fluid, to: target, at: performance.now(), length };
  }
  schedule();
}

function ghostShown(trace) {
  return state.step === 'compare' && Boolean(state.dry)
    && (trace.first?.wet || state.unlocked || state.observed && state.fluid > 0);
}

function populateRecord() {
  const dry = state.dry;
  const wet = state.observed;
  if (!dry || !wet) return;
  set(ui['record-summary'], `你的光以 ${dry.trace.first.angle.toFixed(1)}° 撞上长边。在空气界面，它完全反射。换成浸润液后，临界角升高，同一角度已有一部分光进入液体。`);
  renderPrint(ui['dry-print'], dry.trace, dry.aim, dry.sourceY, null);
  renderPrint(ui['wet-print'], wet.trace, dry.aim, dry.sourceY, wet.bath);
}

function setStep(step, { fill = false, focus = true } = {}) {
  const old = state.step;
  state.step = step;
  state.stageAt = performance.now();
  state.drag = null;
  state.pulse = null;
  state.waterMotion = null;
  ui.scene.classList.remove('is-dragging');
  document.body.dataset.stage = step;
  document.body.classList.toggle('entering', step === 'seek' && old === 'cover');
  ui.cover.hidden = step !== 'cover';
  ui.record.hidden = step !== 'record';
  ui.lab.hidden = !chapters[step];
  ui.steps.hidden = step === 'cover';
  if (step === 'cover') {
    if (focus) ui.start.focus({ preventScroll: true });
    return;
  }
  if (step === 'record') {
    populateRecord();
    for (const button of ui.steps.querySelectorAll('button')) button.removeAttribute('aria-current');
    if (focus) ui['record-title'].focus({ preventScroll: true });
    window.scrollTo(0, 0);
    return;
  }
  if (step === 'compare' && fill) {
    restoreFixed();
    state.fluid = 0;
    state.wasCovered = false;
    updateDials();
    state.hit = null;
    state.shot = null;
    requestFluid(1, 2120);
  }
  if (step === 'expose' && old !== 'record') {
    state.benchWasReady = old === 'compare';
    state.hit = null;
    state.shot = null;
  }
  ui.lab.dataset.from = old;
  set(ui['lab-title'], chapters[step].title);
  set(ui.instructions, chapters[step].prompt);
  if (focus) ui['lab-title'].focus({ preventScroll: true });
  if (old === 'cover' || old === 'record') window.scrollTo(0, 0);
  previousFrame = 0;
  cancelAnimationFrame(frameId);
  draw(state.stageAt);
}

function restoreFixed() {
  if (!state.dry) return;
  state.unlocked = false;
  state.aim = state.actualAim = state.dry.aim;
  state.sourceY = state.actualY = state.dry.sourceY;
  state.hit = null;
  state.shot = null;
  updateDials();
}

function traceNow(simulateFixture, bath) {
  return traceOptics(state.actualAim, state.actualY, simulateFixture ? 1 : 0, bath);
}

function draw(time) {
  frameId = 0;
  if (!chapters[state.step]) return;
  const dt = previousFrame ? clamp(time - previousFrame, 1, 45) : 16.7;
  previousFrame = time;
  const immediate = reduced.matches;
  const delta = immediate ? 1 : 1 - Math.exp(-dt / 38);
  state.actualAim += (state.aim - state.actualAim) * delta;
  state.actualY += (state.sourceY - state.actualY) * delta;
  if (Math.abs(state.aim - state.actualAim) < .03) state.actualAim = state.aim;
  if (Math.abs(state.sourceY - state.actualY) < .08) state.actualY = state.sourceY;
  updateWater(time);
  let fixtures = 0;
  if (state.step === 'compare' || state.step === 'expose' && (state.benchWasReady || immediate)) fixtures = 1;
  else if (state.step === 'expose') fixtures = ease((time - state.stageAt) / 680);
  const bath = state.step === 'compare' ? fluidFor(state.fluid) : null;
  const trace = traceNow(fixtures >= .99, bath);
  if (state.step === 'seek' && trace.first?.type === 'tir' && trace.first.angle > trace.first.critical + .25) state.learned = true;
  registerContact(trace, bath, time);
  const camera = computeCamera(time, trace);
  const age = (time - state.contactAt) / 450;
  const aimable = !state.pulse && (state.step !== 'compare' || state.unlocked);
  const pulse = pulsePoint(time);
  renderBench(ui.glass, context, {
    camera, trace, bath, ghost: ghostShown(trace) ? state.dry.trace : null, fixtures, t: immediate ? 0 : time,
    contactPulse: !immediate && age >= 0 && age < 1 ? age : null, aim: state.actualAim, sourceY: state.actualY,
    aimable, movable: aimable && state.step !== 'seek', hit: state.hit, pulse,
    fluidGuide: state.step === 'compare' && state.dry ? fluidGuide() : null,
  });
  placeLabels(trace, aimable, camera);
  refresh(trace, fixtures);
  const settling = state.aim !== state.actualAim || state.sourceY !== state.actualY || state.waterMotion
    || state.pulse || state.hit && time - state.hit.time < 750 || age < 1 || camera.active || fixtures > 0 && fixtures < 1;
  if (settling || fixtures === 0 && state.step === 'expose') schedule();
}

function updateWater(time) {
  const motion = state.waterMotion;
  if (!motion) return;
  const fraction = clamp((time - motion.at) / motion.length, 0, 1);
  const progression = fraction * fraction * (3 - 2 * fraction);
  state.fluid = motion.from + (motion.to - motion.from) * progression;
  ui.fluid.value = Math.round(state.fluid * 1000);
  set(ui['fluid-output'], `${Math.round(state.fluid * 100)}%`);
  if (fraction >= 1) state.waterMotion = null;
}

function registerContact(trace, bath, time) {
  if (state.step !== 'compare') return;
  const covered = !!trace.first?.wet;
  if (covered && !state.wasCovered) {
    state.contactAt = time;
    tone('wet');
  }
  state.wasCovered = covered;
  if (!covered || state.unlocked) return;
  if (!state.wetOnce) state.wetOnce = true;
  // Sample after the front has passed the interface; the resulting ray has a visible length in the liquid.
  if (!state.observed || (state.observed.trace.rays.find(ray => ray.kind === 'water')?.x2 ?? -1) < bath.right) {
    state.observed = { trace, bath };
  }
}

function computeCamera(time, trace) {
  const camera = { x: world.centerX, y: world.centerY, zoom: 1, active: false };
  if (reduced.matches) return camera;
  const age = time - state.stageAt;
  const compact = ui.glass.clientWidth < 640;
  if (state.step === 'seek' && ui.lab.dataset.from === 'cover' && age < 775) {
    const origin = trace.first ?? { x: 550, y: 270 };
    const presence = 1 - ease(age / 775);
    camera.x += (origin.x - 655) * presence;
    camera.y += (origin.y - camera.y) * presence * .66;
    camera.zoom += presence * (compact ? .55 : 1.06);
    camera.active = true;
  }
  if (state.step === 'compare' && state.waterMotion && state.waterMotion.to === 1 && !state.unlocked) {
    const contact = contactFor(state.dry);
    const presence = Math.sin(Math.PI * clamp((time - state.waterMotion.at) / state.waterMotion.length, 0, 1)) ** 2;
    camera.x += (contact.x - camera.x) * presence * .58;
    camera.y += (contact.y - camera.y) * presence * .56;
    camera.zoom += presence * (compact ? .19 : .45);
    camera.active = true;
  }
  return camera;
}

function placeLabels(trace, aimable, camera) {
  const ring = screenPoint(aimPoint(state.actualAim, state.actualY));
  ui['drag-hint'].hidden = state.touched || !aimable || camera.active || state.step !== 'seek';
  ui['drag-hint'].style.left = `${clamp(ring.x, 49, view.width - 49)}px`;
  ui['drag-hint'].style.top = `${Math.max(8, ring.y - 43)}px`;
  const hit = trace.first;
  const p = hit && screenPoint(hit);
  ui.impact.hidden = !p || view.width < 610 || p.x < 10 || p.x > view.width - 10
    || p.y < 12 || p.y > view.height - 12 || camera.active && state.step === 'seek';
  if (!ui.impact.hidden) {
    const grip = state.step === 'compare' ? screenPoint(fluidGuide()) : null;
    const labelWidth = 114;
    const clearOnLeft = p.x > 160;
    const placeAbove = hit.side === 'top' && p.y > 49;
    const placeBelow = hit.side === 'bottom' && p.y < view.height - 55;
    const y = placeAbove ? p.y - 47 : placeBelow ? p.y + 27 : clamp(p.y - 15, 12, view.height - 37);
    const nearGrip = grip && Math.abs(grip.x - p.x) < labelWidth * .70 && grip.y >= y - 15 && grip.y <= y + 42;
    const nearLegend = y < 43 && p.x < 200;
    const offset = !placeAbove && !placeBelow || nearGrip || nearLegend
      ? (clearOnLeft && !nearLegend ? -(labelWidth + 15) : labelWidth + 15) : 0;
    ui.impact.style.left = `${clamp(p.x + offset, 67, view.width - 67)}px`;
    ui.impact.style.top = `${y}px`;
    ui.impact.classList.toggle('is-leak', hit.type !== 'tir');
    set(ui.impact, hit.type === 'tir' ? '全反射点' : hit.wet ? '光进入浸润液' : '光漏出玻璃');
  }
}

function refresh(trace, fixtures) {
  const step = state.step;
  const comparing = step === 'compare';
  const exposure = step === 'expose';
  const hit = trace.first;
  const canAim = !comparing || state.unlocked;
  ui.incidence.classList.toggle('leak', hit?.type === 'split');
  set(ui.incidence, hit ? `${hit.angle.toFixed(1)}°` : '—');
  set(ui.critical, `${(hit?.critical ?? 41.81).toFixed(1)}°`);
  set(ui['critical-label'], hit?.wet ? '浸润液 · 临界角' : '空气界面 · 临界角');
  set(ui.medium, comparing && state.fluid > 0 ? '玻璃 / 浸润液 / 空气' : '玻璃 / 空气');
  ui['ghost-key'].hidden = !ghostShown(trace);
  ui['aim-control'].hidden = !canAim;
  ui['height-control'].hidden = !canAim || step === 'seek';
  ui['fluid-control'].hidden = !comparing;
  ui.aim.disabled = ui.height.disabled = ui.fluid.disabled = Boolean(state.pulse);
  ui.fire.hidden = !exposure && !(comparing && state.unlocked);
  ui.fire.disabled = Boolean(state.pulse) || fixtures < .99;
  ui.replay.hidden = !comparing;
  ui.replay.disabled = ui.lock.disabled = Boolean(state.pulse);
  ui.lock.hidden = !comparing || !state.wetOnce;
  label(ui.lock, state.unlocked ? '恢复固定角度' : '试着改变光路');
  label(ui.advance, step === 'seek' ? '装入挡片' : exposure ? '沿反射点加液' : '查看观测记录');
  ui.advance.disabled = step === 'seek' ? !state.learned : exposure ? !state.dry || !!state.pulse : !state.observed;
  ui.lab.dataset.result = state.shot?.type ?? (hit?.wet ? 'wet' : hit?.type ?? 'none');
  for (const button of ui.steps.querySelectorAll('button')) {
    button.disabled = button.dataset.for === 'compare' ? !state.dry : button.dataset.for === 'expose' ? !state.learned : false;
    if (button.dataset.for === step) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  }
  if (state.pulse) describe('脉冲正在沿这条光路行进。', '观察它会在哪里被挡住，或者落到哪里。');
  else if (state.shot?.type === 'hit') describe('感光板留下了这次的落点。', exposure ? '沿这次路径加液，看看同一个反射点会发生什么。' : '你改出了另一条能到达感光板的路线。');
  else if (state.shot?.type === 'blocked') describe('光停在挡片上。', '改变方向，让它先撞到玻璃的长边。');
  else if (state.shot?.type === 'leak') describe('光从长边漏出。', '让光更贴着长边走，或把反射点移到干燥的地方。');
  else if (state.shot?.type === 'miss') describe('光从端面出来，落在感光板之外。', '微调方向，也可以移动发射器的高度。');
  else if (step === 'seek') {
    if (hit?.type === 'tir') describe('出射光消失。光全部反射回玻璃。', '入射角已经大于空气界面的临界角。');
    else if (hit) describe('一部分光从玻璃漏了出去。', '让光擦着长边走。入射角从垂直于界面的法线量起。');
    else describe('光直达端面。', '转动发射器，先让光碰到玻璃的一条长边。');
  } else if (exposure) {
    if (fixtures < .99) describe('挡片沿轨道进入光路。', '发射器保留刚才的位置和方向。');
    else if (trace.ready) describe('光已经对准感光板。', '按下曝光，观察这一次落点。');
    else if (trace.events.some(event => event.type === 'blocked')) describe('直路被挡住了。', '让光沿长边反射，从挡片上方或下方绕过去。');
    else describe('先找一条到达感光板的路线。', '光出右端后，调整方向或高度以对准板上的感光区域。');
  } else if (comparing) {
    if (hit?.wet) describe('液体经过反射点，光从这里进入液体。', '临界角升高了。虚线保留你原先的干态光路。');
    else if (state.unlocked) describe('新光路避开了有液体的接触点。', '试着从另一边反射，再观察感光板。');
    else describe('反射点还在空气界面上。', '保持发射位置和角度，拖动液体前沿跨过这个点。');
  }
}

function route(trace, type) {
  const tail = type === 'hit' ? trace.receiver.branch : type === 'leak'
    ? trace.rays.filter(ray => ray.kind === 'escape' || ray.kind === 'water').sort((a, b) => b.power - a.power)[0] : trace.receiver.branch;
  const end = tail ? trace.main.findIndex(ray => Math.hypot(ray.x2 - tail.x1, ray.y2 - tail.y1) < .2) : -1;
  const segments = end === -1 ? trace.main : [...trace.main.slice(0, end + 1), tail];
  let distance = 0;
  const path = [];
  for (const ray of segments) {
    const length = Math.hypot(ray.x2 - ray.x1, ray.y2 - ray.y1);
    if (length < .01) continue;
    path.push({ ray, length, start: distance });
    distance += length;
  }
  return { path, distance };
}

function exposureType(trace) {
  if (trace.ready) return 'hit';
  if (trace.events.some(event => event.type === 'blocked')) return 'blocked';
  if (trace.leakingPower > .26) return 'leak';
  return 'miss';
}

function expose() {
  if (ui.fire.disabled || ui.fire.hidden) return;
  state.actualAim = state.aim;
  state.actualY = state.sourceY;
  state.hit = null;
  state.shot = null;
  const shot = { trace: traceNow(true, state.step === 'compare' ? fluidFor(state.fluid) : null), aim: state.aim, sourceY: state.sourceY };
  shot.type = exposureType(shot.trace);
  const motion = route(shot.trace, shot.type);
  if (reduced.matches || !motion.distance) finishShot(shot, performance.now());
  else state.pulse = { shot, ...motion, start: performance.now(), duration: clamp(motion.distance / .98, 550, 1700) };
  schedule();
}

function finishShot(shot, time) {
  state.shot = shot;
  state.pulse = null;
  if (shot.type === 'hit') {
    if (state.step === 'expose') {
      state.dry = shot;
      state.observed = null;
      state.wetOnce = false;
    }
    state.hit = { time: reduced.matches ? -900 : time, y: shot.trace.receiver.y };
    tone('hit');
  } else tone('miss');
}

function pointOn(path, distance) {
  const { ray, start, length } = path.find(segment => segment.start + segment.length >= distance) ?? path.at(-1);
  const t = clamp((distance - start) / length, 0, 1);
  return { x: ray.x1 + (ray.x2 - ray.x1) * t, y: ray.y1 + (ray.y2 - ray.y1) * t };
}

function pulsePoint(time) {
  const pulse = state.pulse;
  if (!pulse) return null;
  const fraction = clamp((time - pulse.start) / pulse.duration, 0, 1);
  if (fraction >= 1) {
    finishShot(pulse.shot, time);
    return null;
  }
  const distance = fraction * pulse.distance;
  const trail = Array.from({ length: 10 }, (_, i) => pointOn(pulse.path, Math.max(0, distance - (9 - i) * 10)));
  return { trail, current: trail.at(-1) };
}

function updateDials() {
  ui.aim.value = state.aim;
  ui.height.value = state.sourceY;
  ui.fluid.value = Math.round(state.fluid * 1000);
  set(ui['aim-output'], `${state.aim.toFixed(1)}°`);
  set(ui['height-output'], `${Math.round((state.sourceY - 384) / 118 * 100)}%`);
  set(ui['fluid-output'], `${Math.round(state.fluid * 100)}%`);
}

function alter(aim, height) {
  if (state.pulse) return;
  if (state.step === 'compare' && !state.unlocked) return;
  state.aim = Math.round(clamp(aim, -68, 68) * 10) / 10;
  state.sourceY = Math.round(clamp(height, 384, 502));
  state.touched = true;
  state.shot = null;
  state.hit = null;
  updateDials();
  schedule();
}

function scrubFluid(fraction) {
  state.waterMotion = null;
  state.fluid = clamp(fraction, 0, 1);
  state.hit = null;
  state.shot = null;
  updateDials();
  schedule();
}

function aimableTarget(event) {
  const at = benchPoint(ui.glass, event);
  const scale = view.scale;
  if (state.step === 'compare') {
    const guide = fluidGuide();
    if (Math.hypot(guide.x - at.x, guide.y - at.y) * scale < (event.pointerType === 'touch' ? 31 : 23)) return 'fluid';
    if (!state.unlocked) return null;
  }
  const ring = aimPoint(state.actualAim, state.actualY);
  if (Math.hypot(ring.x - at.x, ring.y - at.y) * scale < (event.pointerType === 'touch' ? 29 : 21)) return 'aim';
  if (state.step !== 'seek' && Math.hypot(bench.sourceX - 87 - at.x, state.actualY - at.y) * scale < 28) return 'height';
  return null;
}

ui.glass.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || state.pulse) return;
  const mode = aimableTarget(event);
  if (!mode) return;
  event.preventDefault();
  const location = benchPoint(ui.glass, event);
  state.drag = { id: event.pointerId, mode, y: location.y, height: state.sourceY };
  if (mode === 'fluid') {
    state.drag.x = event.clientX;
    state.drag.fluid = state.fluid;
    state.drag.scale = view.scale;
    state.waterMotion = null;
  }
  state.touched = true;
  ui.glass.setPointerCapture(event.pointerId);
  ui.scene.classList.add('is-dragging');
  schedule();
});
ui.glass.addEventListener('pointermove', event => {
  if (event.pointerId !== state.drag?.id) return;
  const at = benchPoint(ui.glass, event);
  if (state.drag.mode === 'fluid') scrubFluid(state.drag.fluid + (event.clientX - state.drag.x) / (opticalLiquid.width * state.drag.scale));
  else if (state.drag.mode === 'height') alter(state.aim, state.drag.height + at.y - state.drag.y);
  else alter(toDegrees(Math.atan2(at.y - state.actualY, Math.max(22, at.x - bench.sourceX))), state.sourceY);
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  ui.glass.addEventListener(name, event => {
    if (event.pointerId !== state.drag?.id) return;
    state.drag = null;
    ui.scene.classList.remove('is-dragging');
  });
}

ui.aim.addEventListener('input', () => alter(ui.aim.valueAsNumber, state.sourceY));
ui.height.addEventListener('input', () => alter(state.aim, ui.height.valueAsNumber));
ui.fluid.addEventListener('input', () => scrubFluid(ui.fluid.valueAsNumber / 1000));
ui.fluid.addEventListener('pointerdown', () => { state.waterMotion = null; });
ui.fluid.addEventListener('keydown', () => { state.waterMotion = null; });
ui.start.addEventListener('click', () => setStep('seek'));
ui.home.addEventListener('click', () => setStep('cover'));
ui.reset.addEventListener('click', () => {
  Object.assign(state, empty(), { sound: state.sound, step: 'seek' });
  updateDials();
  setStep('seek');
});
ui.steps.addEventListener('click', event => {
  const button = event.target.closest('[data-for]');
  if (!button || button.disabled || button.dataset.for === state.step) return;
  setStep(button.dataset.for, { fill: button.dataset.for === 'compare' && !state.wetOnce });
});
ui.sound.addEventListener('click', () => {
  state.sound = !state.sound;
  ui.sound.setAttribute('aria-pressed', String(state.sound));
  set(ui.sound.querySelector('b'), state.sound ? '音效开' : '音效关');
  tone('wet');
});
ui.fire.addEventListener('click', expose);
ui.advance.addEventListener('click', () => {
  const step = order[order.indexOf(state.step) + 1] ?? 'record';
  if (step !== 'compare') setStep(step);
  else setStep(step, { fill: true });
});
ui.replay.addEventListener('click', () => {
  restoreFixed();
  state.wasCovered = false;
  state.fluid = 0;
  updateDials();
  requestFluid(1);
});
ui.lock.addEventListener('click', () => {
  if (state.unlocked) restoreFixed();
  else { state.unlocked = true; state.waterMotion = null; }
  schedule();
});
ui.return.addEventListener('click', () => setStep('compare'));
new ResizeObserver(schedule).observe(ui.glass);
reduced.addEventListener('change', schedule);
updateDials();
