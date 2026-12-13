export const stageFrame = { x: 64, y: 166, width: 750, height: 506 };
export const stageImageHeight = 416;

export const stageHTML = `<main id="observation-stage">
  <canvas id="observation-water" width="750" height="416" aria-label="热液过程示意"></canvas>
  <div class="journal"><strong>本次记录</strong><output id="observation-record">未记录</output></div>
</main>
<style>
  *{box-sizing:border-box}body{margin:0;background:transparent;font-family:"Microsoft YaHei",sans-serif;color:#dbe9e6}
  #observation-stage{width:750px}canvas{display:block;width:750px;height:416px;background:#12303a}
  .journal{display:flex;gap:22px;align-items:baseline;padding:23px 0;border-bottom:1px solid #37545a;font-size:17px}
  .journal strong{color:#8bd6c1;white-space:nowrap;font-weight:600}.journal output{line-height:1.5}
</style>`;

export const instrumentHTML = `<div class="controls">
  <label for="observation-speed">示意流速<strong id="observation-speed-value">45</strong></label>
  <input type="range" id="observation-speed" min="10" max="90" value="45">
  <button type="button" id="record-current-observation">记下此刻</button>
</div>
<style>
  *{box-sizing:border-box}body{margin:0;color:#c6dad7;background:transparent;font:17px "Microsoft YaHei",sans-serif}
  .controls{display:grid;grid-template-columns:1fr 134px;gap:9px 22px;align-items:center}
  label{grid-column:1;font-size:16px}strong{margin-left:10px;color:#8bd6c1;font-variant-numeric:tabular-nums}
  input{grid-column:1;grid-row:2;width:100%;margin:0;accent-color:#8bd6c1}
  button{grid-column:2;grid-row:1/span 2;height:46px;background:#162e35;color:#c7e5dd;border:1px solid #567772;font:inherit;cursor:pointer}
  button:focus-visible,input:focus-visible{outline:2px solid #eddf9d;outline-offset:2px}button:hover{background:#28444a}
</style>`;

function mountStage(context, phases) {
  const { root, scope, interactions, teacherController } = context;
  const canvas = root.querySelector('#observation-water');
  const record = root.querySelector('#observation-record');
  const win = root.ownerDocument.defaultView;
  const draw = canvas.getContext('2d');
  const reducedMotion = win.matchMedia('(prefers-reduced-motion: reduce)');
  const width = canvas.width;
  const height = canvas.height;
  const field = draw.createLinearGradient(0, 0, width, height);
  field.addColorStop(0, '#102b39');
  field.addColorStop(.62, '#123540');
  field.addColorStop(1, '#13202d');
  const colors = ['#70c8d8', '#f3bb83', '#8ae2c9'];
  const paths = [[96, 77, 220, 178, 360, 343], [148, 341, 261, 391, 428, 266], [428, 266, 500, 146, 461, 56]];
  let phase = phases[0];
  let speed = scope.state.get('reference.observationSpeed') ?? 45;
  let animation = 0;
  let activity = true;

  function render(now) {
    draw.fillStyle = field;
    draw.fillRect(0, 0, width, height);
    draw.strokeStyle = '#89b7bd24';
    draw.lineWidth = 1;
    for (let y = 42; y <= height; y += 48) {
      draw.beginPath(); draw.moveTo(20, y); draw.lineTo(width - 20, y); draw.stroke();
    }
    draw.beginPath();
    draw.moveTo(0, 276);
    draw.bezierCurveTo(196, 228, 332, 335, 428, 266);
    draw.bezierCurveTo(572, 260, 630, 252, width, 271);
    draw.lineTo(width, height); draw.lineTo(0, height); draw.closePath();
    draw.fillStyle = '#101921'; draw.fill();
    draw.strokeStyle = '#73918c'; draw.stroke();
    const activePath = phases.indexOf(phase);
    paths.forEach(([x, y, cx, cy, endX, endY], index) => {
      draw.strokeStyle = colors[index];
      draw.lineWidth = index === activePath ? 5 : 2;
      draw.globalAlpha = index === activePath ? 1 : .19;
      draw.beginPath(); draw.moveTo(x, y); draw.quadraticCurveTo(cx, cy, endX, endY); draw.stroke();
      if (index !== activePath) return;
      const t = Math.min(.90, .15 + (now / 1150) * (speed / 40));
      const remaining = 1 - t;
      const point = (start, control, end) => remaining ** 2 * start + 2 * remaining * t * control + t ** 2 * end;
      const px = point(x, cx, endX), py = point(y, cy, endY);
      draw.beginPath(); draw.arc(px, py, 8, 0, Math.PI * 2); draw.stroke();
    });
    draw.globalAlpha = 1;
    draw.font = '15px "Microsoft YaHei", sans-serif';
    draw.fillStyle = '#c5ddd9';
    draw.fillText('冷海水', 58, 57);
    draw.fillText('深处受热', 270, 377);
    draw.fillText('羽流对位点', 406, 40);
    draw.fillStyle = '#8ae2c9';
    draw.font = '17px "Microsoft YaHei", sans-serif';
    draw.fillText(`示意流速 ${speed}`, 28, 391);
  }

  // Advance one tracer after a real input. The stage stops drawing when the tracer settles.
  function redraw() {
    win.cancelAnimationFrame(animation);
    if (!activity) return;
    if (reducedMotion.matches) { render(1150); return; }
    const started = win.performance.now();
    const tick = now => {
      const elapsed = Math.max(0, now - started);
      render(elapsed);
      if (elapsed < 1150) animation = win.requestAnimationFrame(tick);
    };
    animation = win.requestAnimationFrame(tick);
  }

  function syncFormalPhase() {
    const next = phases.find(candidate => candidate.id === interactions.currentStateId());
    if (!next || next === phase) return;
    phase = next;
    redraw();
  }

  const stops = [teacherController.subscribe(syncFormalPhase),
    scope.state.subscribe('reference.observationSpeed', value => {
      speed = value ?? 45;
      redraw();
    }),
    scope.state.subscribe('reference.observationRecord', value => {
      record.value = value ?? '未记录';
    }),
    scope.events.subscribe('reference.observationCapture', () => {
      scope.state.set('reference.observationRecord', `${phase.title} · 示意流速 ${speed}`);
    }),
    scope.events.subscribe('__runtime.activity', value => {
      activity = Boolean(value.active && value.visible);
      if (!activity) win.cancelAnimationFrame(animation);
      else redraw();
    })];
  record.value = scope.state.get('reference.observationRecord') ?? '未记录';
  syncFormalPhase();
  render(0);
  return () => { win.cancelAnimationFrame(animation); stops.forEach(stop => stop()); };
}

function mountInstrument({ root, scope }) {
  const slider = root.querySelector('#observation-speed');
  const readout = root.querySelector('#observation-speed-value');
  const capture = root.querySelector('#record-current-observation');
  slider.value = scope.state.get('reference.observationSpeed') ?? 45;
  readout.textContent = slider.value;
  function changeSpeed() {
    readout.textContent = slider.value;
    scope.state.set('reference.observationSpeed', Number(slider.value));
  }
  const recordCurrent = () => scope.events.emit('reference.observationCapture', true);
  slider.addEventListener('input', changeSpeed);
  capture.addEventListener('click', recordCurrent);
  return () => {
    slider.removeEventListener('input', changeSpeed);
    capture.removeEventListener('click', recordCurrent);
  };
}

export const stageSource = phases => `const mountStage = ${mountStage.toString()};
  export default { document: 'web', mount(context){ const dispose = mountStage(context, ${JSON.stringify(phases)}); return { update() {}, dispose }; } };`;
export const instrumentSource = `const mountInstrument = ${mountInstrument.toString()};
  export default { document: 'web', mount(context){ const dispose = mountInstrument(context); return { update() {}, dispose }; } };`;
