// The concentric cladding/core, contact glow, and travelling pulse follow
// the optical-field illustration in production/src/fieldnotes-fibre.html.
function makeFibreExhibit(canvas) {
  const width = 1448;
  const height = 392;
  const center = 193;
  const left = 101;
  const right = 1334;
  const outerRadius = 101;
  const coreRadius = 57;
  const plate = layer(width, height);
  const api = plate.getContext('2d');
  const drawing = canvas.getContext('2d');

  function oval(ctx, x, y, rx, ry, fill, edge) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = 1.5; ctx.stroke(); }
  }

  function tube(radius, lip, shades, outline) {
    const top = center - radius;
    const bottom = center + radius;
    const sheen = gradient(api, [0, top, 0, bottom], shades);
    api.fillStyle = sheen;
    api.fillRect(left, top, right - left, radius * 2);
    oval(api, left, center, lip, radius, sheen, outline);
    oval(api, right, center, lip, radius, sheen, outline);
    stroke(api, left, top, right, top, outline, 1.6);
    stroke(api, left, bottom, right, bottom, outline, 1.6);
  }

  api.fillStyle = '#0d191a';
  api.fillRect(0, 0, width, height);
  glow(api, 858, 171, 780, '#12342e', '#163631c4');
  api.save();
  api.translate(740, 306);
  api.scale(1, .10);
  glow(api, 0, 0, 650, '#000d', '#050b09ab');
  api.restore();
  api.fillStyle = api.createPattern(noise, 'repeat');
  api.globalAlpha = .41;
  api.fillRect(0, 0, width, height);
  api.globalAlpha = 1;
  for (let x = 80; x < 1370; x += 16) stroke(api, x, 348, x, 348 + (x % 5 ? 5 : 11), '#7faca46b');
  stroke(api, 78, 361, 1376, 361, '#7ca89972');

  tube(outerRadius, 31, [
    [0, '#709389'], [.035, '#cde5dba8'], [.13, '#648f8658'], [.31, '#294c4588'],
    [.57, '#162d2bba'], [.81, '#3a6a5e54'], [.96, '#83ccb07c'], [1, '#386557'],
  ], '#89bbab9f');
  tube(coreRadius, 19, [
    [0, '#79c5af99'], [.16, '#5e9a85a8'], [.46, '#2d605373'], [.70, '#15423cad'], [.92, '#37816df0'], [1, '#4d917f'],
  ], '#acebd4a8');
  stroke(api, left + 4, center - outerRadius + 10, right - 4, center - outerRadius + 10, '#d9f7e167', 1.6);
  stroke(api, left + 7, center + outerRadius - 10, right - 6, center + outerRadius - 10, '#c8ffd083', 1.4);
  oval(api, left, center, 30, outerRadius, '#26484055', '#8fc5b28b');
  oval(api, left + 3, center, 18, coreRadius, '#316c559e', '#8edfbca1');
  oval(api, right, center, 30, outerRadius, '#78988b3b', '#c0ead6bf');
  oval(api, right + 2, center, 19, coreRadius, '#58947d58', '#b2f2d7d0');
  oval(api, right + 2, center, 13, coreRadius - 7, '#335f4f57', '#defce594');

  const points = [[left, center + 13]];
  let x = left, y = center + 13, slope = -.287;
  while (x < right) {
    const wall = center + (slope < 0 ? -coreRadius : coreRadius);
    const next = Math.min(right, x + (wall - y) / slope);
    y += (next - x) * slope;
    x = next;
    points.push([x, y]);
    slope = -slope;
  }
  let distance = 0;
  const segments = points.slice(1).map((b, index) => {
    const a = points[index];
    const span = { a, b, from: distance, length: Math.hypot(b[0] - a[0], b[1] - a[1]) };
    distance += span.length;
    return span;
  });
  for (const [a, b] of points.slice(1).map((b, i) => [points[i], b])) {
    stroke(api, ...a, ...b, '#73ffce21', 9);
    stroke(api, ...a, ...b, '#ddfff0bd', 2.0);
  }
  for (const contact of points.slice(1, -1)) glow(api, ...contact, 25, '#ddfff0b1', '#59d7af33');

  function at(way) {
    const segment = segments.find(item => item.from + item.length >= way) ?? segments.at(-1);
    const t = clamp((way - segment.from) / segment.length, 0, 1);
    return [segment.a[0] + (segment.b[0] - segment.a[0]) * t, segment.a[1] + (segment.b[1] - segment.a[1]) * t];
  }

  let frame = 0, active = false, started = 0;
  function setup() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    drawing.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  }

  function paint(time) {
    drawing.drawImage(plate, 0, 0);
    const head = media.matches ? distance * .67 : ((time - started) * .52) % (distance + 220);
    drawing.save();
    drawing.globalCompositeOperation = 'screen';
    drawing.lineCap = 'round';
    for (let i = 0; i < 24; i++) {
      const tail = head - (i + 1) * 5;
      if (tail < 0 || tail > distance) continue;
      const strength = 1 - i / 24;
      stroke(drawing, ...at(tail), ...at(tail + 5), `rgba(143,255,211,${.6 * strength})`, 11 + strength * 5);
      stroke(drawing, ...at(tail), ...at(tail + 5), `rgba(244,255,247,${.9 * strength})`, 2.6);
    }
    if (head < distance) glow(drawing, ...at(head), 36, '#ffffffe6', '#9bf6cc64');
    else glow(drawing, ...points.at(-1), 41, '#deffd3ab', '#c0f5bd42');
    drawing.restore();
  }

  function animate(time) {
    paint(time);
    frame = requestAnimationFrame(animate);
  }

  function reconcile() {
    cancelAnimationFrame(frame);
    if (!active || document.hidden) return;
    setup();
    started = performance.now();
    paint(started);
    if (!media.matches) frame = requestAnimationFrame(animate);
  }
  new ResizeObserver(() => { if (active) { setup(); paint(performance.now()); } }).observe(canvas);
  media.addEventListener('change', reconcile);
  document.addEventListener('visibilitychange', reconcile);
  return value => {
    if (active === value) return;
    active = value;
    reconcile();
  };
}
