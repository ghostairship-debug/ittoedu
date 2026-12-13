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
  if (experiment.stage === 0) {
    context.fillStyle = '#f2ce96';
    context.font = '17px "Microsoft YaHei", sans-serif';
    context.fillText('拖住亮环', hx + 24, hy + 7);
  }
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

function rayLayers(rays) {
  context.save();
  context.lineCap = 'round';
  context.lineJoin = 'round';
  const dryExposure = experiment.exposures[0];
  if (experiment.stage === 2 && experiment.showGhost && dryExposure) {
    context.setLineDash([8, 12]);
    for (const segment of dryExposure.rays) {
      if (segment.power < .18) continue;
      stroke(segment.x1, segment.y1, segment.x2, segment.y2, '#ffdf9d76', 2);
    }
    context.setLineDash([]);
  }
  context.globalCompositeOperation = 'screen';
  for (const ray of rays) {
    const alpha = Math.sqrt(ray.power);
    const color = ray.kind === 'glass' ? '139,255,207' : ray.kind === 'water' ? '108,210,247'
      : ray.kind === 'escape' ? '255,179,91' : experiment.stage === 3 ? '213,184,255' : '228,255,212';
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
  const visible = hit && (experiment.stage === 0 || experiment.stage === 2 || experiment.hint);
  contact.hidden = !visible;
  if (!visible) return;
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


