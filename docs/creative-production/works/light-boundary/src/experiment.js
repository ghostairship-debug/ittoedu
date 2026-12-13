const surface = document.querySelector('#stage');
const canvas = document.querySelector('#glass-bench');
const context = canvas.getContext('2d');
const element = id => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const captions = {
  part: element('part'), title: element('chapter-title'), prompt: element('chapter-prompt'),
  result: element('feedback-title'), detail: element('feedback-body'),
};
const buttons = { compare: element('compare'), fire: element('fire'), next: element('advance'),
  review: element('review'), reset: element('reset'), sound: element('sound') };
const contact = element('impact');
const contactTitle = contact.querySelector('strong');
const contactHint = contact.querySelector('span');
const chapters = [
  ['第一段 / 玻璃与空气', '把光留在玻璃里', '拖动发射头旁的亮环，改变它碰到边界的角度。'],
  ['第二段 / 光路试验', '把这束光送到另一端', '旋转亮环，或沿导轨上下拖动发射头。先让右端落点进入感光片。'],
  ['第三段 / 边界变了', '让同一束光穿过新条件', '透明折射液罩住了你原来撞到的一段边界。试着换条反射路线。'],
];

const experiment = { stage: 0, aim: -58, sourceY: 443, showGhost: true, water: null, previous: null,
  learned: false, sent: false, pulse: null, hit: null, result: null, sound: false };
let angle = experiment.aim;
let sourceY = experiment.sourceY;
let liquidReveal = 0;
let splitStarted = null;
let frameTime = 0;
let lastTime = performance.now() / 1000;
let render = true;
let drag = null;
let audioContext;

function say(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function resize() {
  const scale = Math.min(innerWidth / bench.width, innerHeight / bench.height);
  surface.style.setProperty('--scale', String(scale));
  const dpi = clamp(scale * devicePixelRatio, .75, 1.5);
  canvas.width = Math.round(bench.width * dpi);
  canvas.height = Math.round(bench.height * dpi);
  context.setTransform(canvas.width / bench.width, 0, 0, canvas.height / bench.height, 0, 0);
}

function refreshChapter() {
  const [part, title, prompt] = chapters[experiment.stage];
  say(captions.part, part);
  say(captions.title, title);
  say(captions.prompt, prompt);
  buttons.fire.hidden = experiment.stage === 0;
  buttons.compare.hidden = experiment.stage !== 2;
  buttons.next.hidden = experiment.stage === 2;
  buttons.review.hidden = experiment.stage !== 2 || !experiment.sent;
  say(buttons.next, experiment.stage === 0 ? '瞄准感光片 →' : '把空气换成折射液 →');
  canvas.setAttribute('aria-label', '光路试验台。拖亮环调整光束，拖发射头改变高度。左右方向键调角，向上向下移动发射头。');
}

function setAim(value) {
  experiment.aim = clamp(value, -68, 68);
  experiment.result = null;
}

function setHeight(value) {
  experiment.sourceY = clamp(value, 384, 502);
  experiment.result = null;
}

function toStage(event) {
  const bounds = canvas.getBoundingClientRect();
  return { x: (event.clientX - bounds.left) * bench.width / bounds.width, y: (event.clientY - bounds.top) * bench.height / bounds.height };
}

function updatePointer(point) {
  if (drag.mode === 'height') setHeight(point.y);
  else setAim(toDegrees(Math.atan2(point.y - experiment.sourceY, Math.max(22, point.x - bench.sourceX))));
}

canvas.addEventListener('pointerdown', event => {
  const point = toStage(event);
  if (point.x < 190 || point.x > 1350 || point.y < 189 || point.y > 704) return;
  canvas.focus({ preventScroll: true });
  const mode = experiment.stage > 0 && point.x < bench.sourceX + 37 && Math.abs(point.y - experiment.sourceY) < 47 ? 'height' : 'aim';
  drag = { pointer: event.pointerId, mode };
  canvas.setPointerCapture(event.pointerId);
  updatePointer(point);
});
canvas.addEventListener('pointermove', event => {
  if (drag?.pointer === event.pointerId) updatePointer(toStage(event));
});
function endDrag(event) {
  if (drag?.pointer === event.pointerId) drag = null;
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('lostpointercapture', endDrag);

canvas.addEventListener('keydown', event => {
  const step = event.shiftKey ? .25 : 1;
  switch (event.key) {
    case 'ArrowLeft': setAim(experiment.aim - step); break;
    case 'ArrowRight': setAim(experiment.aim + step); break;
    case 'ArrowUp': if (experiment.stage > 0) setHeight(experiment.sourceY - (event.shiftKey ? 1 : 4)); else setAim(experiment.aim - step); break;
    case 'ArrowDown': if (experiment.stage > 0) setHeight(experiment.sourceY + (event.shiftKey ? 1 : 4)); else setAim(experiment.aim + step); break;
    case ' ': if (experiment.stage > 0) shoot(); break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
});

function playTone(success) {
  if (!experiment.sound || !audioContext || audioContext.state !== 'running') return;
  const now = audioContext.currentTime;
  for (const [order, frequency] of (success ? [311, 467, 624] : [135, 100]).entries()) {
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    const start = now + order * .032;
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(.0001, start);
    gain.gain.exponentialRampToValueAtTime(.047 / (order + 1), start + .026);
    gain.gain.exponentialRampToValueAtTime(.0001, start + .43);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start(start);
    oscillator.stop(start + .44);
  }
}

buttons.sound.addEventListener('click', async () => {
  if (experiment.sound) experiment.sound = false;
  else {
    if (!window.AudioContext) { say(buttons.sound, '音效不可用'); return; }
    audioContext ??= new AudioContext();
    try { await audioContext.resume(); experiment.sound = audioContext.state === 'running'; }
    catch { say(buttons.sound, '音效不可用'); return; }
  }
  buttons.sound.setAttribute('aria-pressed', String(experiment.sound));
  say(buttons.sound, experiment.sound ? '关闭音效' : '开启音效');
  if (experiment.sound) playTone(true);
});

buttons.reset.addEventListener('click', () => {
  Object.assign(experiment, { stage: 0, aim: -58, sourceY: 443, showGhost: true, water: null,
    previous: null, learned: false, sent: false, pulse: null, hit: null, result: null });
  liquidReveal = 0;
  splitStarted = null;
  buttons.compare.setAttribute('aria-pressed', 'true');
  say(buttons.compare, '隐藏原路线');
  refreshChapter();
  canvas.focus({ preventScroll: true });
});

buttons.compare.addEventListener('click', () => {
  experiment.showGhost = !experiment.showGhost;
  buttons.compare.setAttribute('aria-pressed', String(experiment.showGhost));
  say(buttons.compare, experiment.showGhost ? '隐藏原路线' : '叠加原路线');
});

buttons.next.addEventListener('click', () => {
  if (experiment.stage === 0 && experiment.learned) {
    experiment.stage = 1;
  } else if (experiment.stage === 1 && experiment.sent && experiment.previous) {
    const bounce = experiment.previous.trace.events.find(event => event.type === 'tir');
    if (!bounce) return;
    const center = clamp(bounce.x, glass.x + opticalLiquid.width / 2 + 18, glass.x + glass.w - opticalLiquid.width / 2 - 18);
    experiment.water = { side: bounce.side, left: center - opticalLiquid.width / 2, right: center + opticalLiquid.width / 2 };
    experiment.stage = 2;
    experiment.aim = experiment.previous.knob;
    experiment.sourceY = experiment.previous.height;
    experiment.hit = null;
    experiment.sent = false;
    experiment.result = null;
  } else return;
  refreshChapter();
  canvas.focus({ preventScroll: true });
});

buttons.fire.addEventListener('click', shoot);
let hasReviewNavigation = false;
window.courseNavigationReady?.then(nav => {
  nav.bindControl(buttons.review, { type: 'step.next' });
  hasReviewNavigation = true;
}).catch(() => {});
buttons.review.addEventListener('click', () => {
  if (hasReviewNavigation) return;
  say(captions.result, '靠长边留住光，从端面放它出去');
  say(captions.detail, '入射角从法线量起。折射液越接近玻璃的折射率，留住光的条件越苛刻。');
});

function routeForPulse(trace) {
  const escaping = trace.rays.filter(ray => ray.kind === 'escape' || ray.kind === 'water').sort((a, b) => b.power - a.power)[0];
  const tail = trace.ready ? trace.receiver.branch
    : escaping?.power > trace.receiver.power ? escaping : trace.receiver.branch ?? escaping;
  const index = tail ? trace.main.findIndex(segment => Math.hypot(segment.x2 - tail.x1, segment.y2 - tail.y1) < .1) : -1;
  const segments = index < 0 ? trace.main : [...trace.main.slice(0, index + 1), tail];
  const route = [];
  let distance = 0;
  for (const ray of segments) {
    const length = Math.hypot(ray.x2 - ray.x1, ray.y2 - ray.y1);
    if (length < .01) continue;
    route.push({ ...ray, start: distance, distance: length });
    distance += length;
  }
  return { route, length: distance };
}

function wetRegion() {
  if (!experiment.water || !liquidReveal) return null;
  const { side, left, right } = experiment.water;
  const advance = 1 - (1 - liquidReveal) ** 1.6;
  return { side, left, right: left + (right - left) * advance,
    depth: opticalLiquid.depth * Math.min(1, advance * 2.2) };
}

function getTrace() {
  return traceOptics(angle, sourceY, experiment.stage, wetRegion());
}

function shoot() {
  if (experiment.stage === 0 || experiment.pulse || experiment.water && liquidReveal <= .98) return;
  angle = experiment.aim;
  sourceY = experiment.sourceY;
  const trace = getTrace();
  experiment.hit = null;
  experiment.result = null;
  const route = routeForPulse(trace);
  if (!route.length) return;
  experiment.pulse = { started: frameTime, duration: reducedMotion.matches ? .16 : clamp(route.length / 1100, .72, 1.75),
    ...route, trace, knob: angle, height: sourceY };
}

function pointAlong(route, distance) {
  const segment = route.find(item => distance <= item.start + item.distance) ?? route.at(-1);
  const t = clamp((distance - segment.start) / segment.distance, 0, 1);
  return { x: segment.x1 + (segment.x2 - segment.x1) * t, y: segment.y1 + (segment.y2 - segment.y1) * t };
}

function pulseAt() {
  const pulse = experiment.pulse;
  if (!pulse) return null;
  const progress = clamp((frameTime - pulse.started) / pulse.duration, 0, 1);
  if (progress === 1) {
    if (pulse.trace.ready) {
      experiment.sent = true;
      experiment.hit = { x: bench.receiverX, y: pulse.trace.receiver.y, power: pulse.trace.receiver.power, start: frameTime };
      if (experiment.stage === 1) experiment.previous = { trace: pulse.trace, knob: pulse.knob, height: pulse.height };
    }
    experiment.result = pulse.trace.ready ? 'hit' : pulse.trace.leakingPower > .5 ? 'leaked'
      : pulse.trace.events.some(event => event.type === 'blocked') ? 'blocked' : 'miss';
    playTone(pulse.trace.ready);
    experiment.pulse = null;
    return null;
  }
  const distance = pulse.length * progress;
  const position = pointAlong(pulse.route, distance);
  const trail = Array.from({ length: 16 }, (_, index) => ({
    ...pointAlong(pulse.route, Math.max(0, distance - (15 - index) * 11)), a: index / 15,
  }));
  return { ...position, progress, trail, active: true };
}

function stroke(x1, y1, x2, y2, color, width) {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.beginPath();
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.stroke();
}

function circle(x, y, radius, fill, strokeColor = null, width = 1) {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  if (fill) { context.fillStyle = fill; context.fill(); }
  if (strokeColor) { context.lineWidth = width; context.strokeStyle = strokeColor; context.stroke(); }
}

function hardware() {
  context.save();
  context.lineCap = 'round';
  stroke(bench.sourceX - 28, 382, bench.sourceX - 28, 505, '#697f71', 2);
  for (let y = 386; y <= 502; y += 16) stroke(bench.sourceX - 34, y, bench.sourceX - 21, y, '#647567', 1.3);
  const rotation = toRadians(angle);
  const x = bench.sourceX;
  const y = sourceY;
  const hx = x + Math.cos(rotation) * 107;
  const hy = y + Math.sin(rotation) * 107;
  context.shadowColor = '#ffe4b6';
  context.shadowBlur = 20;
  circle(x, y, 20, '#2a3330', '#af9c74', 2);
  circle(x, y, 9, '#ffce77', '#ffecc8', 1.6);
  context.shadowBlur = 0;
  context.setLineDash([2, 6]);
  stroke(x, y, hx, hy, '#ffdb9bbe', 2);
  context.setLineDash([]);
  circle(hx, hy, 18, '#252d29', '#ffde9b', drag?.mode === 'aim' ? 3 : 2);
  circle(hx, hy, 4, '#ffe8bb');
  context.fillStyle = '#f2ce96';
  context.font = '17px "Microsoft YaHei", sans-serif';
  context.fillText('拖动', hx + 24, hy + 7);
  if (experiment.stage > 0) {
    stroke(absorber.x, absorber.top, absorber.x, absorber.bottom, '#070e0e', 12);
    stroke(absorber.x - 5, absorber.top, absorber.x - 5, absorber.bottom, '#768579', 1.2);
    stroke(absorber.x + 5, absorber.top, absorber.x + 5, absorber.bottom, '#9c6c4d', 1.2);
    context.font = '15px "Microsoft YaHei", sans-serif';
    context.fillStyle = '#a1b0a3';
    context.fillText('挡光片', absorber.x + 15, absorber.bottom + 18);
  }
  context.restore();
}

function liquid(bath) {
  if (!bath || bath.right - bath.left < 1) return;
  const boundaryY = bath.side === 'top' ? glass.y : glass.y + glass.h;
  const sign = bath.side === 'top' ? -1 : 1;
  const edge = boundaryY + sign * bath.depth;
  const path = new Path2D();
  path.moveTo(bath.left, boundaryY);
  path.lineTo(bath.left, edge);
  for (let x = bath.left; x < bath.right; x += 7) {
    const wave = reducedMotion.matches ? 0 : Math.sin(x * .041 - frameTime * 4.6) * Math.min(bath.depth / 5, 2.5 + (1 - liquidReveal) * 6);
    path.lineTo(x, edge + wave);
  }
  path.quadraticCurveTo(bath.right, edge, bath.right, boundaryY);
  path.closePath();
  const paint = context.createLinearGradient(0, edge, 0, boundaryY);
  paint.addColorStop(0, '#658f9c28');
  paint.addColorStop(1, '#60c9e577');
  context.fillStyle = paint;
  context.fill(path);
  context.strokeStyle = '#95c6ccba';
  context.lineWidth = 1.5;
  context.stroke(path);
  if (liquidReveal < 1 && !reducedMotion.matches) {
    context.save();
    context.clip(path);
    context.globalCompositeOperation = 'screen';
    const front = context.createLinearGradient(bath.right - 90, 0, bath.right, 0);
    front.addColorStop(0, '#6fd2f100');
    front.addColorStop(.72, '#6fd2f12b');
    front.addColorStop(1, '#a5e9ffad');
    context.fillStyle = front;
    context.fillRect(bath.right - 90, Math.min(edge, boundaryY) - 10, 90, bath.depth + 20);
    context.restore();
  }
  if (liquidReveal > .75) {
    context.fillStyle = '#c1ecee';
    context.font = '18px "Microsoft YaHei", sans-serif';
    context.fillText('折射液 n = 1.47', bath.left + 15, (edge + boundaryY) / 2 + 7);
  }
}

function rayLayers(trace) {
  context.save();
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (experiment.water && experiment.previous && experiment.showGhost) {
    context.setLineDash([8, 12]);
    const previous = experiment.previous.trace;
    for (const segment of [...previous.main, previous.receiver.branch].filter(Boolean)) {
      if (segment.power < .18) continue;
      stroke(segment.x1, segment.y1, segment.x2, segment.y2, '#ffdf9d76', 2);
    }
    context.setLineDash([]);
  }
  context.globalCompositeOperation = 'screen';
  for (const ray of trace.rays) {
    const alpha = Math.sqrt(ray.power);
    const color = ray.kind === 'glass' ? '139,255,207' : ray.kind === 'output' ? '228,255,212' : ray.kind === 'water' ? '108,210,247' : '255,179,91';
    for (const [size, strength] of [[25, .065], [10, .19], [4.2, .4], [1.8, .96]]) {
      stroke(ray.x1, ray.y1, ray.x2, ray.y2, `rgba(${color},${alpha * strength})`, size * (.5 + alpha * .5));
    }
  }
  context.restore();
}

function drawReceiver(trace, hit) {
  const x = bench.receiverX;
  const y = bench.receiverY;
  const power = hit?.power ?? (trace.ready ? .24 : 0);
  context.save();
  context.fillStyle = '#0a100d';
  context.strokeStyle = '#759183';
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(x - 13, y - 68, 43, 136, 11);
  context.fill();
  context.stroke();
  if (power) { context.shadowBlur = 27 * power; context.shadowColor = '#b4ffc8'; }
  stroke(x, y - bench.receiverRadius, x, y + bench.receiverRadius, power ? '#d2f8d3' : '#6c8a78', 9);
  context.shadowBlur = 0;
  stroke(x + 17, y - 29, x + 17, y + 29, power ? '#adcf87' : '#45564e', 2);
  if (hit) {
    const developing = reducedMotion.matches ? 1 : 1 - Math.exp(-3.5 * hit.age);
    const top = Math.max(y - bench.receiverRadius, hit.y - 28 * developing);
    const bottom = Math.min(y + bench.receiverRadius, hit.y + 28 * developing);
    const emulsion = context.createLinearGradient(0, top, 0, bottom);
    emulsion.addColorStop(0, '#73efbd00');
    emulsion.addColorStop(.5, '#e9ffc8f0');
    emulsion.addColorStop(1, '#73efbd00');
    context.fillStyle = emulsion;
    context.fillRect(x - 8, top, 16, bottom - top);
    stroke(x + 10, hit.y, x + 30, hit.y, '#d9ffb8', 1.6);
  }
  if (experiment.stage > 0) {
    context.fillStyle = '#b2c5b7';
    context.font = '18px "Microsoft YaHei", sans-serif';
    context.fillText('感光片', x - 28, y + 91);
  }
  const projected = trace.receiver.y;
  if (projected !== null && projected > 183 && projected < 719 && trace.receiver.power > .025) {
    circle(x, projected, trace.ready ? 7 : 4, trace.ready ? '#f4ffcf' : '#f7b764', '#1a261e', 1.5);
    if (!trace.ready && experiment.stage > 0) {
      context.setLineDash([5, 6]);
      stroke(x + 25, projected, x + 25, y + Math.sign(projected - y) * bench.receiverRadius, '#9eb6a796', 1.5);
    }
  }
  context.restore();
}

function drawAngle(trace) {
  const wetHit = trace.events.find(event => event.wet);
  const hit = wetHit ?? trace.first;
  contact.hidden = !hit;
  if (!hit) return;
  const sign = hit.side === 'top' ? 1 : -1;
  const hitColor = hit.type === 'tir' ? '#a9e9b9' : '#ffd18b';
  context.save();
  context.setLineDash([4, 6]);
  stroke(hit.x, hit.y - sign * 38, hit.x, hit.y + sign * 64, '#c1d4caab', 1.6);
  context.setLineDash([]);
  const normalAngle = sign > 0 ? Math.PI / 2 : -Math.PI / 2;
  context.strokeStyle = hitColor;
  context.lineWidth = 2;
  context.beginPath();
  context.arc(hit.x, hit.y, 39, normalAngle, normalAngle + sign * toRadians(hit.angle), sign < 0);
  context.stroke();
  circle(hit.x, hit.y, 3.4, '#efffea');
  context.restore();
  contact.style.left = String(clamp(hit.x + 53, 325, 1120)) + 'px';
  contact.style.top = String(hit.y + (sign > 0 ? 25 : -95)) + 'px';
  const relation = hit.angle.toFixed(1) === hit.critical.toFixed(1) ? '≈' : hit.type === 'tir' ? '>' : '<';
  contact.classList.toggle('leak', hit.type !== 'tir');
  say(contactTitle, `${hit.angle.toFixed(1)}° ${relation} ${hit.critical.toFixed(1)}°`);
  say(contactHint, `${hit.wet ? '玻璃 → 折射液' : '玻璃 → 空气'} · ${hit.type === 'tir' ? '全反射' : '折弯逸出'}`);
}

function feedback(trace) {
  if (experiment.stage === 0 && trace.first?.type === 'tir' && trace.first.angle > trace.first.critical + .18) experiment.learned = true;
  buttons.next.disabled = experiment.stage === 0 ? !experiment.learned : !experiment.sent;
  buttons.fire.disabled = Boolean(experiment.pulse) || Boolean(experiment.water && liquidReveal < .99);
  buttons.review.hidden = experiment.stage !== 2 || !experiment.sent;
  let result = '', detail = '';
  if (experiment.stage === 0) {
    if (trace.first?.type === 'tir') { result = '光被这条边界留住了'; detail = '入射角超过临界角。还能改变它碰到边界的位置。'; }
    else if (trace.first) { result = '边界漏光了'; detail = '让光擦着玻璃边缘走。入射角从边界的法线量起。'; }
    else { result = '这束光还没碰到长边'; detail = '把发射口略微转向上下，让光撞一次玻璃长边。'; }
  } else if (experiment.stage === 2 && liquidReveal < 1) {
    result = '折射液正在沿着你的反射面铺开';
    detail = '看液面经过刚才的反射点时，光往哪里走。';
  } else if (experiment.pulse) { result = '光脉冲正在途中'; detail = '沿实际计算出来的折线路径前进。你现在也可以调整下一束。'; }
  else if (experiment.result === 'hit' || experiment.sent && !experiment.result) {
    result = '感光片亮了';
    detail = experiment.stage === 1 ? '长边留住光，右端放它出去。下一段会改变你实际碰过的一条边界。' : '同一座装置，第二条可行光路。叠加原路线可以看出你绕开了什么。';
  } else if (experiment.result === 'blocked' || trace.events.some(event => event.type === 'blocked')) {
    result = '挡光片遮住了直线'; detail = '把光引到上边或下边，在玻璃里折一下再经过中间。';
  } else if (experiment.result === 'leaked' || trace.leakingPower > .62 && !trace.ready) {
    result = experiment.stage === 2 && trace.events.some(event => event.wet) ? '原路线在折射液里漏光' : '大部分光从长边逸出了';
    detail = experiment.stage === 2 ? '可换一侧反射，或拖发射头改变撞到边界的位置。' : '调小相对玻璃长边的仰角，先把光留在玻璃内。';
  } else if (trace.ready) { result = '落点已进入感光片'; detail = `经过 ${trace.receiver.bounces} 次全反射。按「发出一束脉冲」，看光抵达。`; }
  else { result = '看右边的光斑落在哪里'; detail = '让光先在长边反射，再把右端落点微调到感光片。从发射头转向，方向键也能微调。'; }
  say(captions.result, result);
  say(captions.detail, detail);
  surface.dataset.stage = String(experiment.stage);
  surface.dataset.angle = experiment.aim.toFixed(2);
  surface.dataset.ready = String(trace.ready);
  surface.dataset.sent = String(experiment.sent);
  surface.dataset.interaction = experiment.pulse ? 'pulse' : experiment.result ?? 'aim';
  surface.dataset.leak = trace.leakingPower.toFixed(3);
}

function animate(timestamp) {
  const now = timestamp / 1000;
  const delta = clamp(now - lastTime, 0, .04);
  lastTime = now;
  if (render) {
    frameTime += delta;
    const factor = reducedMotion.matches ? 1 : 1 - Math.exp(-20 * delta);
    angle += (experiment.aim - angle) * factor;
    sourceY += (experiment.sourceY - sourceY) * factor;
    liquidReveal = experiment.water ? reducedMotion.matches ? 1 : Math.min(1, liquidReveal + delta * .69) : 0;
    const bath = wetRegion();
    const trace = traceOptics(angle, sourceY, experiment.stage, bath);
    const spill = trace.rays.find(ray => ray.kind === 'water');
    if (spill && splitStarted === null && liquidReveal < 1) splitStarted = frameTime;
    const split = spill && splitStarted !== null ? { ...spill, age: frameTime - splitStarted } : null;
    const pulse = pulseAt();
    const hit = experiment.hit ? { ...experiment.hit, age: frameTime - experiment.hit.start } : null;
    context.clearRect(0, 0, bench.width, bench.height);
    drawOpticalStage(context, { stage: experiment.stage, energy: trace.receiver.power, angle, success: hit ? .7 : 0, time: reducedMotion.matches ? 0 : frameTime });
    liquid(bath);
    rayLayers(trace);
    drawLightMotion(context, { time: frameTime, dt: delta, stage: experiment.stage, rays: trace.rays,
      events: trace.events, beamAlpha: 1, pulse, hit, split, reduced: reducedMotion.matches });
    hardware();
    drawReceiver(trace, hit);
    drawAngle(trace);
    feedback(trace);
  }
  requestAnimationFrame(animate);
}

resize();
addEventListener('resize', resize);
new IntersectionObserver(([entry]) => { render = entry.isIntersecting; }).observe(canvas);
refreshChapter();
requestAnimationFrame(animate);
