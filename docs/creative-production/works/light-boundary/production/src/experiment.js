const surface = document.querySelector('#stage');
const canvas = document.querySelector('#glass-bench');
const context = canvas.getContext('2d');
const element = id => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const captions = {
  part: element('part'), title: element('chapter-title'), prompt: element('prompt'),
  result: element('feedback-title'), detail: element('feedback-body'),
};
const buttons = Object.fromEntries(['compare', 'fire', 'advance', 'review', 'reset', 'sound', 'hint']
  .map(id => [id, element(id)]));
const contact = element('impact');
const contactTitle = contact.querySelector('strong');
const contactHint = contact.querySelector('span');
const exposureDisplay = element('exposure');
const frames = Array.from(exposureDisplay.querySelectorAll('i'));
const layerControl = element('layers');
const layerButtons = Array.from(layerControl.querySelectorAll('button'));
const readout = element('readout');
const score = makeOpticalScore();

const chapters = [
  { part: '临界', title: '把光留在玻璃里', prompt: '拖动亮环，改变光束碰到玻璃边缘的角度。', advance: '装上底片 →',
    hint: '把光束慢慢转平。折射光消失时，留意入射角和临界角的关系。' },
  { part: '第一次曝光', title: '让光绕过挡片', prompt: '转动亮环，或沿左侧导轨上下拖动发射头，让右侧的感光片接住光。', advance: '改变界面 →',
    hint: '从水平略偏向一个长边。让光先反射、越过黑色挡片，再用方向键微调落点。' },
  { part: '第二次曝光', title: '旧路失效了', prompt: '折射液会铺过你刚才用的反射点。试试从另一侧走，或挪动发射头。', advance: '放入半透片 →',
    hint: '可以把光束转向对面的干燥长边。也可以上下移动发射头，避开沾液的一段。' },
  { part: '第三次曝光', title: '一束光，两次到达', prompt: '拖动右侧半透片的紫色手柄，使透射光和反射光同时对准感光片。', advance: '冲洗底片 →',
    hint: '先让光穿过半透片。此时只转动紫色手柄，让另一支光落在第二块感光片。键盘 A / D 也可转动半透片。' },
  { part: '暗房', title: '你写下的光路', prompt: '三次曝光留在同一张底片上。反射点、岔路和落点都来自你刚才的操作。' },
];
const palette = ['cyan', 'amber', 'violet'];
const labels = ['干态', '加液', '分光'];

const experiment = {
  stage: 0, aim: -58, sourceY: 443, tilt: -36, orientation: 1,
  exposures: [], water: null, pulse: null, receipts: [], contacts: [],
  showGhost: true, learned: false, hint: false, result: null,
  detail: 'all', wetContact: null, shutter: null, developmentAt: null,
};
let angle = experiment.aim;
let sourceY = experiment.sourceY;
let tilt = experiment.tilt;
let liquidReveal = 0;
let frameTime = 0;
let lastTime = performance.now() / 1000;
let isVisible = true;
let drag = null;
let soundOn = false;
let reviewAvailable = false;

function say(node, value) {
  if (node.textContent !== value) node.textContent = value;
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
  const { stage } = experiment;
  const chapter = chapters[stage];
  say(captions.part, chapter.part);
  say(captions.title, chapter.title);
  say(captions.prompt, chapter.prompt);
  say(buttons.advance, chapter.advance ?? '');
  buttons.advance.hidden = stage === 4;
  buttons.compare.hidden = stage !== 2;
  buttons.fire.hidden = stage === 0 || stage === 4;
  buttons.hint.hidden = stage === 4;
  buttons.reset.hidden = true;
  buttons.review.hidden = true;
  layerControl.hidden = true;
  experiment.hint = false;
  buttons.hint.setAttribute('aria-pressed', 'false');
  readout.hidden = stage === 4;
  contact.hidden = true;
  canvas.setAttribute('aria-label', stage === 4 ? '三次曝光生成的光路底片'
    : '光学台。拖亮环改变方向，左右键微调，向上向下移动发射头。分光时，用 A 或 D 旋转半透片。');
  surface.dataset.stage = String(stage);
  showExposureCount();
}

function stagePointer(event) {
  const bounds = canvas.getBoundingClientRect();
  return { x: (event.clientX - bounds.left) * bench.width / bounds.width,
    y: (event.clientY - bounds.top) * bench.height / bounds.height };
}

function setAim(value) {
  experiment.aim = clamp(value, -68, 68);
  experiment.result = null;
}

function setHeight(value) {
  experiment.sourceY = clamp(value, 384, 502);
  experiment.result = null;
}

function setTilt(value) {
  experiment.tilt = clamp(value, splitterDesign.minAngle, splitterDesign.maxAngle);
  experiment.result = null;
}

function handleDrag(point) {
  if (drag.mode === 'height') setHeight(point.y);
  else if (drag.mode === 'splitter') setTilt(splitterAngle(point.x, point.y, experiment.orientation));
  else setAim(toDegrees(Math.atan2(point.y - experiment.sourceY, Math.max(22, point.x - bench.sourceX))));
}

const canAdjust = () => experiment.stage < 4 && !experiment.pulse && !experiment.shutter &&
  (experiment.stage !== 2 || liquidReveal >= 1) &&
  (experiment.stage === 0 || experiment.exposures.length < experiment.stage);

canvas.addEventListener('pointerdown', event => {
  if (!canAdjust() || drag || (event.pointerType === 'mouse' && event.button !== 0)) return;
  const point = stagePointer(event);
  let mode;
  if (experiment.stage === 3) {
    const handle = splitterHandle(tilt, experiment.orientation);
    if (Math.hypot(point.x - handle.x, point.y - handle.y) < 42) mode = 'splitter';
  }
  if (!mode && (point.x < 188 || point.x > 1310 || point.y < 185 || point.y > 710)) return;
  mode ??= experiment.stage > 0 && point.x < bench.sourceX + 36 && Math.abs(point.y - experiment.sourceY) < 46 ? 'height' : 'aim';
  canvas.focus({ preventScroll: true });
  drag = { pointer: event.pointerId, mode };
  canvas.setPointerCapture(event.pointerId);
  handleDrag(point);
});
canvas.addEventListener('pointermove', event => {
  if (drag?.pointer === event.pointerId && canAdjust()) handleDrag(stagePointer(event));
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, event => {
    if (drag?.pointer === event.pointerId) drag = null;
  });
}

canvas.addEventListener('keydown', event => {
  if (!canAdjust()) return;
  const step = event.shiftKey ? .25 : 1;
  switch (event.key.toLowerCase()) {
    case 'arrowleft': setAim(experiment.aim - step); break;
    case 'arrowright': setAim(experiment.aim + step); break;
    case 'arrowup': if (experiment.stage > 0) setHeight(experiment.sourceY - (event.shiftKey ? 1 : 4)); else setAim(experiment.aim - step); break;
    case 'arrowdown': if (experiment.stage > 0) setHeight(experiment.sourceY + (event.shiftKey ? 1 : 4)); else setAim(experiment.aim + step); break;
    case 'a': case '[': if (experiment.stage === 3) setTilt(experiment.tilt - step); else return; break;
    case 'd': case ']': if (experiment.stage === 3) setTilt(experiment.tilt + step); else return; break;
    case ' ': if (experiment.stage > 0) shoot(); else return; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
});

buttons.sound.addEventListener('click', async () => {
  soundOn = await score.setEnabled(!soundOn);
  buttons.sound.setAttribute('aria-pressed', String(soundOn));
  say(buttons.sound, soundOn ? '关闭声音' : '开启声音');
});
buttons.hint.addEventListener('click', () => {
  experiment.hint = !experiment.hint;
  buttons.hint.setAttribute('aria-pressed', String(experiment.hint));
});
buttons.compare.addEventListener('click', () => {
  experiment.showGhost = !experiment.showGhost;
  buttons.compare.setAttribute('aria-pressed', String(experiment.showGhost));
  say(buttons.compare, experiment.showGhost ? '隐藏旧光路' : '叠加旧光路');
});
buttons.fire.addEventListener('click', shoot);
buttons.advance.addEventListener('click', advance);
buttons.reset.addEventListener('click', () => {
  Object.assign(experiment, { stage: 0, aim: -58, sourceY: 443, tilt: splitterDesign.startAngle, orientation: 1,
    exposures: [], water: null, pulse: null, receipts: [], contacts: [], showGhost: true,
    learned: false, result: null, detail: 'all', wetContact: null, shutter: null, developmentAt: null });
  angle = experiment.aim;
  sourceY = experiment.sourceY;
  liquidReveal = 0;
  buttons.compare.setAttribute('aria-pressed', 'true');
  say(buttons.compare, '隐藏旧光路');
  for (const button of layerButtons) button.setAttribute('aria-pressed', String(button.dataset.layer === 'all'));
  refreshChapter();
  canvas.focus({ preventScroll: true });
});
for (const button of layerButtons) {
  button.addEventListener('click', () => {
    experiment.detail = button.dataset.layer;
    for (const other of layerButtons) other.setAttribute('aria-pressed', String(other === button));
  });
}
window.courseNavigationReady?.then(nav => {
  nav.bindControl(buttons.review, { type: 'step.next' });
  reviewAvailable = true;
}).catch(() => {});

function wetRegion() {
  if (!experiment.water || !liquidReveal) return null;
  const { side, left, right } = experiment.water;
  const front = 1 - (1 - liquidReveal) ** 1.6;
  return { side, left, right: left + (right - left) * front,
    depth: opticalLiquid.depth * Math.min(1, front * 2.2) };
}

function advance() {
  const { stage, exposures, learned } = experiment;
  if (experiment.shutter || experiment.pulse || (stage === 0 ? !learned : exposures.length < stage)) return;
  if (stage === 3) {
    experiment.shutter = frameTime;
    score.develop();
    return;
  }
  if (stage === 1) {
    const shot = exposures[0];
    const bounce = shot.bounce;
    const half = opticalLiquid.width / 2;
    const center = clamp(bounce.x, glass.x + half + 18, glass.x + glass.w - half - 18);
    experiment.water = { side: bounce.side, left: center - half, right: center + half };
    experiment.aim = shot.angle;
    experiment.sourceY = shot.sourceY;
    score.flood();
  }
  if (stage === 2) {
    const shot = exposures[1];
    experiment.aim = shot.angle;
    experiment.sourceY = shot.sourceY;
    experiment.orientation = shot.receiver.branch.y2 >= shot.receiver.branch.y1 ? 1 : -1;
    const incoming = { receiver: shot.receiver };
    const resting = splitterDesign.startAngle;
    const hasAligned = traceSplitter(incoming, resting, experiment.orientation).both;
    experiment.tilt = hasAligned ? [-26, -46, -16, -56, 0, -70].find(candidate => {
      const setup = traceSplitter(incoming, candidate, experiment.orientation);
      return setup.sensors.a.hit && !setup.sensors.b.hit;
    }) ?? -12 : resting;
    tilt = experiment.tilt;
  }
  experiment.stage += 1;
  experiment.result = null;
  experiment.receipts = [];
  experiment.contacts = [];
  refreshChapter();
  canvas.focus({ preventScroll: true });
}

function shoot() {
  if (experiment.stage === 0 || !canAdjust() || experiment.water && liquidReveal < 1) return;
  angle = experiment.aim;
  sourceY = experiment.sourceY;
  tilt = experiment.tilt;
  const trace = traceOptics(angle, sourceY, experiment.stage, wetRegion());
  const splitter = experiment.stage === 3 ? traceSplitter(trace, tilt, experiment.orientation) : null;
  const route = followTrack(trace, splitter);
  if (!route.length) return;
  const hue = palette[experiment.stage - 1];
  experiment.receipts = [];
  experiment.contacts = [];
  experiment.result = null;
  experiment.pulse = { ...route, started: frameTime, trace, splitter, hue, angle, sourceY,
    pace: reducedMotion.matches ? route.length / .18 : clamp(route.length / 1.45, 830, 1240),
    nextContact: 0, nextArrival: 0, cleared: false };
  experiment.pulse.arrivals.sort((a, b) => a.at - b.at);
  score.fire(hue);
}

function pulseFrame() {
  const pulse = experiment.pulse;
  if (!pulse) return [];
  const distance = (frameTime - pulse.started) * pulse.pace;
  for (const [list, index, target, play] of [
    [pulse.contacts, 'nextContact', experiment.contacts, item => score.contact(item)],
    [pulse.arrivals, 'nextArrival', experiment.receipts, item => score.hit(item)],
  ]) {
    while (pulse[index] < list.length && list[pulse[index]].at <= distance) {
      const item = { ...list[pulse[index]++], start: frameTime, hue: pulse.hue };
      target.push(item);
      play(item);
    }
  }
  if (distance < pulse.length) return pulseHeads(pulse, distance);
  if (!pulse.cleared) {
    pulse.cleared = true;
    const { trace, splitter } = pulse;
    const complete = splitter ? splitter.both && trace.receiver.bounces >= 1 : trace.ready;
    if (complete) {
      experiment.exposures.push({ label: labels[experiment.stage - 1], hue: pulse.hue, rays: pulse.rays,
        receiver: trace.receiver, angle: pulse.angle, sourceY: pulse.sourceY,
        bounce: trace.events.find(event => event.type === 'tir') });
      showExposureCount();
    }
    experiment.result = complete ? 'hit' : pulse.arrivals.length ? 'partial'
      : trace.leakingPower > .55 ? 'leaked' : trace.events.some(event => event.type === 'blocked') ? 'blocked' : 'miss';
  }
  if (frameTime - pulse.started - pulse.length / pulse.pace > (reducedMotion.matches ? .1 : .54)) experiment.pulse = null;
  return [];
}

function showExposureCount() {
  const amount = experiment.exposures.length;
  exposureDisplay.setAttribute('aria-label', '已曝光 ' + amount + ' / 3');
  for (const [index, frame] of frames.entries()) frame.dataset.exposed = String(index < amount);
}

function feedback(trace, splitter) {
  const { stage, result, pulse, exposures, hint } = experiment;
  if (stage === 0 && trace.first?.type === 'tir' && trace.first.angle > trace.first.critical + .18) experiment.learned = true;
  const complete = stage > 0 && exposures.length === stage;
  const ready = splitter ? splitter.both && trace.receiver.bounces >= 1 : trace.ready;
  const filling = stage === 2 && liquidReveal < 1;
  buttons.advance.disabled = Boolean(pulse || experiment.shutter) || (stage === 0 ? !experiment.learned : !complete);
  buttons.fire.disabled = Boolean(pulse || experiment.shutter) || filling;
  buttons.fire.hidden = stage === 0 || complete;
  let title, detail;
  if (stage === 0 && trace.first?.type === 'tir') {
    title = '光被留住了'; detail = '入射角超过临界角。现在给这束光加一个目的地。';
  } else if (stage === 0 && !trace.first) {
    title = '光还没碰到长边'; detail = '拖动亮环向上或向下，让光撞到玻璃的长边。';
  } else if (stage === 0) {
    title = '边界在漏光'; detail = '入射角从法线量起。让光沿着玻璃边缘斜着擦过去。';
  } else if (filling) {
    title = '看折射液越过你的反射点'; detail = '前沿一到，原先返回玻璃的光就折进了液体。';
  } else if (result === 'hit') {
    title = ['','第一次曝光完成','第二次曝光完成','两处感光片先后亮起'][stage];
    detail = ['','这条路线被底片记住了。下一幕从你真正碰过的边界开始。','你找到了另一条路。两条路线都将留在底片里。','第三次曝光记录了实际分叉。把三次曝光放进暗房。'][stage];
  } else if (pulse && !pulse.cleared) {
    title = '脉冲正在途中'; detail = '光从每个实际接触点继续前进。留意分叉和抵达的位置。';
  } else if (result === 'partial') {
    title = '只照到一片'; detail = '追着另一束光的落点转动半透片，再曝光一次。';
  } else if (result === 'blocked' || trace.events.some(event => event.type === 'blocked')) {
    title = '挡片截住了光'; detail = '让光沿长边反射，再从挡片的上方或下方穿过。';
  } else if (trace.leakingPower > .58 || result === 'leaked') {
    title = trace.events.some(event => event.wet) ? '原路把光漏进了折射液' : '大部分光从长边跑掉了';
    detail = stage > 1 ? '换一个反射边，或在左边沿导轨挪动发射头。' : '让入射光沿玻璃边缘掠过，先把光留在里面。';
  } else if (ready) {
    title = stage === 3 ? '两片都对准了' : '光落到了感光片上';
    detail = stage === 3 ? '曝光后，两束脉冲会按实际路径的长短先后到达。' : '按下「曝光」，用一次脉冲把这条路线留下。';
  } else if (stage === 3 && !splitter.intercepted) {
    title = '光还没穿过半透片'; detail = '转动发射头，让右端出去的光穿过紫色薄片。';
  } else if (stage === 3) {
    const offset = splitter.sensors.b.misalignment;
    title = offset !== null && !splitter.sensors.b.hit && Math.abs(offset) > splitter.targets.b.radius
      ? '反射光落在 B 的' + (offset < 0 ? '左侧' : '右侧') : '分开的两束光都需要落点';
    detail = '拖紫色手柄调整反射束。用 A / D 可逐度转动半透片。';
  } else {
    title = '看右侧光斑落在哪里'; detail = '旋转亮环或挪动左侧的发射头，把落点调进感光片。';
  }
  say(captions.result, title);
  say(captions.detail, hint && !pulse && !complete && !filling ? chapters[stage].hint : detail);
  surface.dataset.angle = experiment.aim.toFixed(2);
  surface.dataset.height = experiment.sourceY.toFixed(1);
  surface.dataset.tilt = experiment.tilt.toFixed(2);
  surface.dataset.leak = trace.leakingPower.toFixed(3);
  surface.dataset.ready = String(ready);
  surface.dataset.exposures = String(exposures.length);
  surface.dataset.interaction = pulse && !pulse.cleared ? 'pulse' : result ?? (filling ? 'fill' : 'aim');
  if (splitter) {
    surface.dataset.sensorA = String(splitter.sensors.a.hit);
    surface.dataset.sensorB = String(splitter.sensors.b.hit);
  } else {
    delete surface.dataset.sensorA;
    delete surface.dataset.sensorB;
  }
}

function darkroom() {
  const progress = reducedMotion.matches ? 1 : clamp((frameTime - experiment.developmentAt) / 4.6, 0, 1);
  const { exposures, detail } = experiment;
  const done = progress >= 1;
  drawOpticalNegative(context, { time: frameTime, progress, exposures, reduced: reducedMotion.matches, detail });
  layerControl.hidden = !done;
  buttons.review.hidden = !done || !reviewAvailable;
  buttons.reset.hidden = !done;
  surface.dataset.developed = String(done);
  if (!done) {
    say(captions.result, '底片正在显影');
    say(captions.detail, '沿着药液前沿，三次曝光的转折逐渐浮出来。');
  } else if (detail === 'all') {
    say(captions.result, '三次曝光叠成一张图');
    say(captions.detail, '逐层比较光碰过的边界，以及第三束光从哪里分开。');
  } else {
    const shot = exposures[['first', 'second', 'third'].indexOf(detail)];
    say(captions.result, shot.label + '曝光');
    say(captions.detail, '发射方向 ' + shot.angle.toFixed(1).replace('-', '−') + '°，玻璃内经过 ' + shot.receiver.bounces + ' 次全反射。');
  }
}

function shutterFrame() {
  if (experiment.shutter === null) return 0;
  const progress = reducedMotion.matches ? 1 : clamp((frameTime - experiment.shutter) / 1.1, 0, 1);
  if (progress >= .49 && experiment.stage < 4) {
    experiment.stage = 4;
    experiment.developmentAt = frameTime;
    refreshChapter();
  }
  if (progress === 1) {
    experiment.shutter = null;
    return 0;
  }
  return Math.sin(progress * Math.PI) ** 1.6;
}

function drawShutter(amount) {
  if (!amount) return;
  const cover = 625 * amount;
  const paint = context.createLinearGradient(0, 0, 0, cover);
  paint.addColorStop(0, '#07080d');
  paint.addColorStop(.98, '#0b0d12');
  paint.addColorStop(1, '#6b5a61');
  context.fillStyle = paint;
  context.save();
  context.transform(1, -.13, 0, 1, 0, 80);
  context.fillRect(0, -120, 1600, cover + 120);
  context.translate(1600, 900);
  context.rotate(Math.PI);
  context.fillRect(0, -130, 1600, cover + 130);
  context.restore();
}

function instrument() {
  const damping = reducedMotion.matches ? 1 : 1 - Math.exp(-20 * delta);
  angle += (experiment.aim - angle) * damping;
  sourceY += (experiment.sourceY - sourceY) * damping;
  tilt += (experiment.tilt - tilt) * damping;
  liquidReveal = experiment.water ? reducedMotion.matches ? 1 : Math.min(1, liquidReveal + delta * .57) : 0;
  const bath = wetRegion();
  const stage = experiment.stage;
  const trace = traceOptics(angle, sourceY, stage, bath);
  const splitter = stage === 3 ? traceSplitter(trace, tilt, experiment.orientation) : null;
  const rays = splitter ? [...trace.rays.filter(ray => ray.kind !== 'output'), ...splitter.rays] : trace.rays;
  const spill = stage === 2 ? trace.rays.find(ray => ray.kind === 'water') : null;
  if (spill && experiment.wetContact === null && liquidReveal < 1) {
    experiment.wetContact = frameTime;
    score.contact({ x: spill.x1, power: spill.power, kind: 'split', hue: 'amber' });
  }
  const split = spill && experiment.wetContact !== null ? { ...spill, age: frameTime - experiment.wetContact } : null;
  const pulses = pulseFrame();
  const hits = experiment.receipts.map(hit => ({ ...hit, age: frameTime - hit.start }));
  experiment.contacts = experiment.contacts.filter(point => frameTime - point.start < .82);
  const contacts = experiment.contacts.map(point => ({ ...point, age: frameTime - point.start }));
  const power = splitter ? Math.max(splitter.sensors.a.power, splitter.sensors.b.power) : trace.receiver.power;
  const hue = palette[stage - 1] ?? 'cyan';
  drawOpticalStage(context, { stage, energy: power, angle, sourceY, filmPower: Math.max(...hits.map(hit => hit.power), 0),
    shotCount: experiment.exposures.length, success: hits.length ? .7 : 0, time: reducedMotion.matches ? 0 : frameTime });
  liquid(bath);
  rayLayers(rays);
  hardware();
  if (splitter) drawOpticalSplitter(context, { solution: splitter, tilt, time: frameTime,
    stage, hue, receipts: { a: hits.some(hit => hit.sensor === 'a'), b: hits.some(hit => hit.sensor === 'b') },
    reduced: reducedMotion.matches, orientation: experiment.orientation });
  else drawReceiver(trace, hits.at(-1));
  drawLightMotion(context, { time: frameTime, dt: delta, stage, rays, events: trace.events,
    hue, beamAlpha: 1, pulses, hits, split, contacts, reduced: reducedMotion.matches });
  drawAngle(trace);
  score.update({ stage, leak: trace.leakingPower, power, angle });
  feedback(trace, splitter);
}

let delta = 0;
function animate(timestamp) {
  const now = timestamp / 1000;
  delta = clamp(now - lastTime, 0, .05);
  lastTime = now;
  if (isVisible) {
    frameTime += delta;
    const shutter = shutterFrame();
    context.clearRect(0, 0, bench.width, bench.height);
    if (experiment.stage === 4) {
      darkroom();
      score.update({ stage: 4, leak: 0, power: 0, angle: 0 });
    } else {
      instrument();
      delete surface.dataset.developed;
    }
    drawShutter(shutter);
  }
  requestAnimationFrame(animate);
}

resize();
addEventListener('resize', resize);
new IntersectionObserver(([entry]) => {
  isVisible = entry.isIntersecting;
  score.setVisible(isVisible);
}).observe(canvas);
refreshChapter();
requestAnimationFrame(animate);
