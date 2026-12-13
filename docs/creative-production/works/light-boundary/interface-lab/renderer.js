const world = { width: 1600, height: 582, centerX: 800, centerY: 441 };
const view = { scale: 1, x: 800, y: 441, width: 1600, height: 582, fit: 1 };
const rim = { x: glass.x - 2, y: glass.y - 1, w: glass.w + 4, h: glass.h + 2 };
const color = { beam: '#d9fff4', aura: '#72f7d8', leak: '#ffcf91', sensor: '#f6de9f', dry: '#b3c6d6' };

function layer(w, h) {
  const image = document.createElement('canvas');
  image.width = w;
  image.height = h;
  return image;
}

function materialNoise() {
  const texture = layer(256, 256);
  const ctx = texture.getContext('2d');
  const pixels = ctx.createImageData(256, 256);
  let state = 192e3;
  function random() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  for (let i = 0; i < pixels.data.length; i += 4) {
    const value = random() > .55 ? 225 : 9;
    pixels.data[i] = value;
    pixels.data[i + 1] = value;
    pixels.data[i + 2] = value;
    pixels.data[i + 3] = 26 * random();
  }
  ctx.putImageData(pixels, 0, 0);
  return texture;
}

const noise = materialNoise();

function stroke(ctx, x1, y1, x2, y2, paint, width = 1) {
  ctx.strokeStyle = paint;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function round(ctx, x, y, w, h, radius, fill, outline) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (outline) { ctx.strokeStyle = outline; ctx.lineWidth = 1; ctx.stroke(); }
}

function gradient(ctx, axis, values) {
  const paint = ctx.createLinearGradient(...axis);
  values.forEach(([position, shade]) => paint.addColorStop(position, shade));
  return paint;
}

function glow(ctx, x, y, radius, tint, middle = '#85efc945') {
  const paint = ctx.createRadialGradient(x, y, 0, x, y, radius);
  paint.addColorStop(0, tint);
  paint.addColorStop(.23, middle);
  paint.addColorStop(1, '#00000000');
  ctx.fillStyle = paint;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function polishedMetal(ctx, x, y, w, h) {
  return gradient(ctx, [x, y, x, y + h], [
    [0, '#799287'], [.1, '#405750'], [.26, '#52635d'], [.44, '#1e2b29'], [.69, '#0a1111'], [.88, '#1e2d29'], [1, '#45665b'],
  ]);
}

function fastener(ctx, x, y, radius = 5) {
  ctx.fillStyle = '#080d0d';
  ctx.beginPath(); ctx.arc(x, y, radius + 2, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = polishedMetal(ctx, x - radius, y - radius, radius * 2, radius * 2);
  ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
  stroke(ctx, x - radius * .6, y - radius * .65, x + radius * .6, y + radius * .65, '#111717', 1.2);
}

function makeBench() {
  const image = layer(1780, 900);
  const ctx = image.getContext('2d');
  const plate = ctx.createRadialGradient(855, 430, 40, 800, 410, 908);
  plate.addColorStop(0, '#2c3c3b'); plate.addColorStop(.49, '#192826'); plate.addColorStop(1, '#0a1211');
  ctx.fillStyle = plate;
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.fillStyle = ctx.createPattern(noise, 'repeat');
  ctx.globalAlpha = .64;
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.globalAlpha = 1;
  for (let y = 156; y < 780; y += 23) {
    stroke(ctx, 104, y, 1696, y, y % 2 ? '#83998b10' : '#000b0a53');
    stroke(ctx, 104, y + 1, 1696, y + 1, '#cde4dc09');
  }
  for (const railY of [185, 728]) {
    round(ctx, 165, railY - 8, 1358, 16, 3, polishedMetal(ctx, 0, railY - 8, 0, 16), '#0b1715');
    stroke(ctx, 185, railY - 5, 1504, railY - 5, '#8da6a171', 1.2);
    for (let x = 205; x < 1500; x += 12) {
      stroke(ctx, x, railY - 5, x, railY - (x % 5 === 0 ? -4 : 0), '#b2c3bc76');
    }
    for (const x of [175, 1513]) fastener(ctx, x, railY, 3.5);
  }
  for (const x of [45, 1552]) {
    round(ctx, x, 127, 12, 638, 3, '#151d1c', '#40564e66');
    for (let y = 160; y < 764; y += 88) fastener(ctx, x + 6, y, 2.7);
  }
  const fade = ctx.createRadialGradient(839, 441, 370, 839, 441, 950);
  fade.addColorStop(0, '#00000000');
  fade.addColorStop(1, '#000906d9');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, image.width, image.height);
  return image;
}

const benchArt = makeBench();

function drawGlass(ctx, ray) {
  const { x, y, w, h } = rim;
  ctx.save();
  ctx.shadowColor = '#000e';
  ctx.shadowBlur = 40;
  ctx.shadowOffsetX = 8;
  ctx.shadowOffsetY = 19;
  round(ctx, x - 5, y + 10, w + 11, h + 18, 16, '#131e1d');
  ctx.restore();
  const side = gradient(ctx, [x, y + h - 11, x, y + h + 30], [
    [0, '#55a39088'], [.21, '#2c5443d9'], [.62, '#11231fbf'], [.82, '#7ba89094'], [1, '#0d1615'],
  ]);
  round(ctx, x - 3, y + 10, w + 11, h + 18, 14, side, '#406257d9');
  ctx.save();
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 12); ctx.clip();
  ctx.globalAlpha = .97;
  ctx.drawImage(benchArt, x - 16, y + 8, w + 30, h - 10, x, y, w, h);
  ctx.globalAlpha = .27;
  for (const [width, m] of [[12, 1], [9, .44], [5, .3]]) {
    ctx.drawImage(benchArt, x + 2 + width * 1.8, y + 12, width, h - 6, x + width * m, y + 2, width, h - 4);
    ctx.drawImage(benchArt, x + w - width * 3, y - 5, width, h - 4, x + w - width * 1.2, y, width, h);
  }
  ctx.globalAlpha = 1;
  const face = gradient(ctx, [x, y, x + w * .4, y + h], [
    [0, '#849f9326'], [.18, '#5c9b881c'], [.31, '#b9edda12'], [.542, '#172f2783'], [.66, '#669c8535'], [.88, '#95d6b72c'], [1, '#20b18737'],
  ]);
  ctx.fillStyle = face; ctx.fillRect(x, y, w, h);
  const ref = gradient(ctx, [x + w * .1, y, x + w * .65, y + h], [
    [0, '#0a2b2b00'], [.30, '#a2e7cd0c'], [.54, '#dbffee40'], [.62, '#608b7330'], [.89, '#021d1700'],
  ]);
  ctx.beginPath();
  ctx.moveTo(x - 35, y + 41); ctx.lineTo(x + 266, y + 3); ctx.lineTo(x + w + 36, y + h - 111);
  ctx.lineTo(x + w + 34, y + h - 32); ctx.lineTo(x + w - 140, y + h - 30);
  ctx.closePath(); ctx.fillStyle = ref; ctx.fill();
  const topFresnel = gradient(ctx, [x, y, x, y + 83], [[0, '#defeedaf'], [.032, '#b0f2cf4b'], [.116, '#71a99812'], [1, '#59968f00']]);
  ctx.fillStyle = topFresnel; ctx.fillRect(x, y, w, 83);
  const bottomFresnel = gradient(ctx, [x, y + h - 77, x, y + h], [[0, '#9bcdbb00'], [.82, '#a9dec315'], [.96, '#bff9d662'], [1, '#ddf9e8a5']]);
  ctx.fillStyle = bottomFresnel; ctx.fillRect(x, y + h - 77, w, 77);
  ctx.restore();
  round(ctx, x, y, w, h, 12, null, '#addfc3d9');
  round(ctx, x + 3, y + 3, w - 6, h - 6, 9, null, '#dcffe57e');
  round(ctx, x + 8, y + 9, w - 16, h - 18, 7, null, '#d3ffe728');
  const specular = gradient(ctx, [x, y, x + w, y], [[0, '#caefdf1a'], [.17, '#defdea9c'], [.48, '#eafff2e8'], [.63, '#d6fcec64'], [1, '#b5ffe823']]);
  stroke(ctx, x + 17, y + 1, x + w - 14, y + 1, specular, 2);
  stroke(ctx, x + 19, y + h + 18, x + w - 15, y + h + 18, specular, 1.45);
  stroke(ctx, x + 11, y + h + 25, x + w - 5, y + h + 25, '#8bd9bd53');
  stroke(ctx, x + w - 1, y + 15, x + w - 1, y + h - 11, '#e2ffeb82', 2);
  glow(ctx, bench.sourceX + 6, ray.sourceY, 54, '#baefd945', '#61ffcd19');
}

function drawEmitter(ctx, aim, sourceY, enabled, canMove) {
  const sourceX = bench.sourceX;
  stroke(ctx, sourceX - 86, 319, sourceX - 86, 565, '#324941', 8);
  stroke(ctx, sourceX - 87, 321, sourceX - 87, 563, '#94a89e9a', 1.2);
  for (let y = 327; y < 560; y += 14) stroke(ctx, sourceX - 83, y, sourceX - 76, y, '#a2b6ab55');
  ctx.save();
  ctx.translate(sourceX, sourceY);
  ctx.rotate(toRadians(aim));
  ctx.shadowColor = '#010807';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 7;
  round(ctx, -106, -25, 106, 50, 6, polishedMetal(ctx, -100, -25, 100, 50), '#62746a');
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  round(ctx, -100, -18, 52, 36, 3, '#17201f', '#667b704d');
  for (let x = -96; x < -51; x += 4) stroke(ctx, x, -18, x, 18, x % 3 ? '#818c8170' : '#9eaaa073');
  round(ctx, -48, -24, 22, 48, 3, polishedMetal(ctx, -48, -24, 22, 48), '#839087aa');
  round(ctx, -30, -20, 21, 40, 3, '#131c1c', '#5c7569');
  round(ctx, -12, -15, 13, 30, 2, '#749d8f', '#b2e0cf');
  glow(ctx, 1, 0, 28, '#defff1a7', '#90ffe077');
  round(ctx, -3, -7, 5, 14, 1, '#dfffee');
  ctx.restore();

  if (!enabled) return;
  const ring = aimPoint(aim, sourceY);
  const ringTan = toRadians(aim);
  ctx.save();
  ctx.globalAlpha = .65;
  ctx.setLineDash([3, 5]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#bae6d2';
  ctx.beginPath(); ctx.arc(sourceX, sourceY, 109, Math.max(-1.05, ringTan - .40), Math.min(1.05, ringTan + .40)); ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.translate(ring.x, ring.y);
  glow(ctx, 0, 0, 38, '#e0fff3ce', '#8beac45f');
  ctx.beginPath(); ctx.arc(0, 0, 15, 0, Math.PI * 2);
  ctx.fillStyle = '#1e3b34bb'; ctx.fill(); ctx.strokeStyle = '#e1fff1'; ctx.lineWidth = 2.2; ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, 4.1, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
  ctx.restore();

  if (canMove) {
    round(ctx, sourceX - 98, sourceY - 11, 20, 22, 3, '#204c40', '#9bddc3');
    for (const d of [-5, 0, 5]) stroke(ctx, sourceX - 93, sourceY + d, sourceX - 83, sourceY + d, '#dcfff0b5');
  }
}

function aimPoint(aim, y) {
  return { x: bench.sourceX + 109 * Math.cos(toRadians(aim)), y: y + 109 * Math.sin(toRadians(aim)) };
}

function drawFixtures(ctx, visibility, t, hit) {
  if (visibility <= .002) return;
  ctx.save();
  const shutterTravel = (1 - visibility) * (-glass.h - 35);
  const stackTravel = (1 - visibility) * 270;
  ctx.globalAlpha = Math.min(1, visibility * 1.7);
  ctx.save();
  ctx.translate(0, shutterTravel);
  stroke(ctx, absorber.x, glass.y - 51, absorber.x, absorber.top - 2, '#111a19c4', 6);
  stroke(ctx, absorber.x - 3, glass.y - 51, absorber.x - 3, absorber.top - 2, '#b1c9b28f', 1);
  round(ctx, absorber.x - 33, 179, 66, 23, 4, polishedMetal(ctx, 0, 179, 0, 23), '#82988a');
  fastener(ctx, absorber.x - 24, 189, 2.5);
  fastener(ctx, absorber.x + 24, 189, 2.5);
  ctx.shadowBlur = 20; ctx.shadowColor = '#000c'; ctx.shadowOffsetX = 7;
  const plate = gradient(ctx, [absorber.x - 20, 406, absorber.x + 14, 479], [[0, '#67786d'], [.11, '#242d2b'], [.62, '#101717'], [1, '#424f48']]);
  round(ctx, absorber.x - 14, absorber.top - 1, 25, absorber.bottom - absorber.top + 2, 4, plate, '#8498909e');
  ctx.shadowBlur = 0; ctx.shadowOffsetX = 0;
  for (let y = absorber.top + 6; y < absorber.bottom - 5; y += 7) stroke(ctx, absorber.x - 10, y, absorber.x + 4, y, '#bdcdb83b');
  ctx.restore();
  ctx.translate(stackTravel, 0);
  const startY = bench.receiverY - 78;
  round(ctx, bench.receiverX - 37, startY - 16, 73, 187, 10, '#1c2b28', '#799087');
  round(ctx, bench.receiverX - 23, startY - 7, 55, 171, 5, polishedMetal(ctx, 0, startY - 7, 0, 171), '#657a6b');
  round(ctx, bench.receiverX - 20, startY + 5, 38, 142, 4, '#b8b3a1', '#e8e2d3');
  round(ctx, bench.receiverX - 18, bench.receiverY - bench.receiverRadius, 34, bench.receiverRadius * 2, 3, '#d1cbbc');
  stroke(ctx, bench.receiverX - 31, bench.receiverY - bench.receiverRadius, bench.receiverX - 22, bench.receiverY - bench.receiverRadius, '#e3ce91');
  stroke(ctx, bench.receiverX - 31, bench.receiverY + bench.receiverRadius, bench.receiverX - 22, bench.receiverY + bench.receiverRadius, '#e3ce91');
  for (let y = startY + 9; y < startY + 146; y += 10) stroke(ctx, bench.receiverX - 15, y, bench.receiverX - 11, y, '#5f6255ab');
  if (hit) {
    const developed = Math.min(1, Math.max(.07, (t - hit.time) / 720));
    glow(ctx, bench.receiverX - 2, hit.y, 47 * developed + 12, '#fff3bfe3', '#e7bb638b');
    for (let i = 0; i < 7; i++) {
      const length = (4 + i * 6) * developed;
      stroke(ctx, bench.receiverX - 9 + 3 * i, hit.y - length, bench.receiverX - 9 + 3 * i, hit.y + length, `rgba(172,104,37,${.66 - i * .06})`, 1.3);
    }
  }
  fastener(ctx, bench.receiverX + 23, startY - 1, 3);
  fastener(ctx, bench.receiverX + 23, startY + 155, 3);
  ctx.restore();
}

function drawLiquid(ctx, bath, t, impact) {
  if (!bath) return;
  const sign = bath.side === 'top' ? -1 : 1;
  const y = sign < 0 ? glass.y : glass.y + glass.h;
  const left = bath.left;
  const right = bath.right;
  const thickness = bath.depth * sign;
  const bend = Math.min(Math.abs(thickness) * .47, 21);
  const lift = Math.sin(t / 540) * Math.min(3.4, bend * .15);
  const tint = gradient(ctx, [right, y, right, y + thickness], [
    [0, '#e9cb827e'], [.09, '#c69b477c'], [.43, '#a4752c50'], [.78, '#caa05974'], [1, '#eac88691'],
  ]);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.bezierCurveTo(right + bend * .28, y + thickness * .66, right - bend * .81, y + thickness + lift, right - bend * 1.7, y + thickness + lift);
  ctx.bezierCurveTo(left + (right - left) * .56, y + thickness * .86, left + bend * 1.2, y + thickness * 1.03, left + 4, y + thickness * .70);
  ctx.quadraticCurveTo(left - 5, y + thickness * .27, left, y);
  ctx.shadowBlur = 11; ctx.shadowColor = '#ffc87362';
  ctx.fillStyle = tint; ctx.fill(); ctx.strokeStyle = '#f9d9969e'; ctx.lineWidth = 1.65; ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.clip();
  ctx.globalAlpha = .29;
  ctx.drawImage(benchArt, left - 12, Math.min(y, y + thickness) - 9, right - left + 29, Math.abs(thickness) + 10,
    left - 6, Math.min(y, y + thickness), right - left + 23, Math.abs(thickness) + 4);
  ctx.globalAlpha = 1;
  stroke(ctx, left + 5, y + sign * 2, right - 2, y + sign * 2, '#fff1c5cf', 1.5);
  glow(ctx, right, y + thickness * .65, 29, '#ffdfa16c', '#ecc57746');
  if (impact) glow(ctx, impact.x, y, 72, '#ffe4aad1', '#ffca745d');
  ctx.restore();
}

function drawTrace(ctx, trace, isGhost = false, quiet = false) {
  if (!trace) return;
  ctx.save();
  ctx.lineCap = 'round';
  if (isGhost) { ctx.setLineDash([6, 8]); ctx.globalAlpha = .67; }
  for (const ray of trace.rays) {
    if (ray.power < .014) continue;
    const wet = ray.kind === 'water' || ray.kind === 'escape';
    const strength = Math.sqrt(ray.power);
    const core = isGhost ? color.dry : wet ? color.leak : color.beam;
    ctx.globalAlpha = isGhost ? .49 * strength : strength * (quiet ? .62 : 1);
    if (!isGhost) {
      ctx.shadowColor = wet ? '#ffb769' : color.aura;
      ctx.shadowBlur = (wet ? 11 : 15) * strength;
      stroke(ctx, ray.x1, ray.y1, ray.x2, ray.y2, wet ? '#f2a6566a' : '#81ffe871', wet ? 5.6 : 6.8);
    }
    stroke(ctx, ray.x1, ray.y1, ray.x2, ray.y2, core, isGhost ? 1.8 : 1.8 + strength * 1.4);
  }
  ctx.restore();
}

function drawContact(ctx, event, pulse) {
  if (!event) return;
  const tone = event.type === 'tir' ? '#a1ffe2' : '#ffd49a';
  const normal = Math.atan2(event.normal.y, event.normal.x);
  const bend = Math.acos(clamp(Math.cos(toRadians(event.angle)), 0, 1));
  const direction = event.side === 'top' ? -1 : 1;
  ctx.save();
  ctx.setLineDash([4, 4]);
  stroke(ctx, event.x, event.y - 45, event.x, event.y + 45, '#b2dfcf9f', 1.25);
  ctx.setLineDash([]);
  ctx.strokeStyle = `${tone}a4`;
  ctx.beginPath();
  ctx.arc(event.x, event.y, 25, normal + Math.PI, normal + Math.PI + direction * bend, direction < 0);
  ctx.stroke();
  glow(ctx, event.x, event.y, pulse ? 92 : 34, tone + (pulse ? 'ff' : '91'), tone + '30');
  ctx.beginPath(); ctx.arc(event.x, event.y, 3.8, 0, Math.PI * 2);
  ctx.fillStyle = '#fcfffa'; ctx.fill();
  if (pulse) {
    ctx.beginPath(); ctx.arc(event.x, event.y, 13 + pulse * 33, 0, Math.PI * 2);
    ctx.globalAlpha = 1 - pulse; ctx.strokeStyle = '#ffebc7'; ctx.lineWidth = 1.2; ctx.stroke();
  }
  ctx.restore();
}

function drawPulse(ctx, p) {
  if (!p) return;
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.lineCap = 'round';
  for (let i = 1; i < p.trail.length; i++) {
    const before = p.trail[i - 1];
    const after = p.trail[i];
    ctx.globalAlpha = i / p.trail.length;
    ctx.shadowColor = '#b3fff2'; ctx.shadowBlur = 20;
    stroke(ctx, before.x, before.y, after.x, after.y, '#bbfff4', 2 + i / 7);
  }
  ctx.globalAlpha = 1;
  glow(ctx, p.current.x, p.current.y, 39, '#fff', '#94ffdbb4');
  ctx.restore();
}

function drawFluidGuide(ctx, guide) {
  if (!guide) return;
  ctx.save();
  ctx.setLineDash([2, 5]);
  stroke(ctx, guide.left, guide.y, guide.left + opticalLiquid.width, guide.y, '#ffe3ab9a');
  ctx.setLineDash([]);
  stroke(ctx, guide.targetX, guide.y - 5, guide.targetX, guide.y + 5, '#ffe5a5d1');
  glow(ctx, guide.x, guide.y, 28, '#ffe9b356', '#eac98646');
  ctx.beginPath();
  ctx.arc(guide.x, guide.y, 10.8, 0, Math.PI * 2);
  ctx.fillStyle = '#503e29'; ctx.fill(); ctx.strokeStyle = '#ffe1aa'; ctx.lineWidth = 1.8; ctx.stroke();
  stroke(ctx, guide.x - 4, guide.y, guide.x + 4, guide.y, '#ffe8b7', 1.3);
  ctx.restore();
}

function resizeView(canvas, ctx, camera) {
  const bounds = canvas.getBoundingClientRect();
  const dpr = Math.min(2, devicePixelRatio || 1);
  const width = Math.max(1, Math.round(bounds.width * dpr));
  const height = Math.max(1, Math.round(bounds.height * dpr));
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const fit = Math.min(bounds.width / world.width, bounds.height / world.height);
  view.scale = fit * camera.zoom; view.x = camera.x; view.y = camera.y;
  view.width = bounds.width; view.height = bounds.height; view.fit = fit;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#101917'; ctx.fillRect(0, 0, bounds.width, bounds.height);
  ctx.translate(bounds.width / 2, bounds.height / 2);
  ctx.scale(view.scale, view.scale);
  ctx.translate(-camera.x, -camera.y);
}

function screenPoint(point) {
  return { x: view.width / 2 + (point.x - view.x) * view.scale, y: view.height / 2 + (point.y - view.y) * view.scale };
}

function benchPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  return { x: view.x + (event.clientX - rect.left - view.width / 2) / view.scale, y: view.y + (event.clientY - rect.top - view.height / 2) / view.scale };
}

function renderBench(canvas, ctx, scene) {
  resizeView(canvas, ctx, scene.camera);
  ctx.drawImage(benchArt, 0, 0);
  drawGlass(ctx, scene);
  drawLiquid(ctx, scene.bath, scene.t, scene.trace.first?.wet ? scene.trace.first : null);
  drawTrace(ctx, scene.ghost, true);
  drawTrace(ctx, scene.trace, false, !!scene.pulse);
  drawFixtures(ctx, scene.fixtures, scene.t, scene.hit);
  drawEmitter(ctx, scene.aim, scene.sourceY, scene.aimable, scene.movable);
  drawContact(ctx, scene.trace.first, scene.contactPulse);
  drawPulse(ctx, scene.pulse);
  drawFluidGuide(ctx, scene.fluidGuide);
}

function renderPrint(canvas, trace, aim, sourceY, bath) {
  canvas.width = 1000;
  canvas.height = 376;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(.65, 0, 0, .65, -19, -95);
  ctx.drawImage(benchArt, 0, 0);
  drawGlass(ctx, { sourceY });
  drawLiquid(ctx, bath, 0, trace.first?.wet ? trace.first : null);
  drawTrace(ctx, trace);
  drawFixtures(ctx, 1, 770, trace.ready ? { time: 0, y: trace.receiver.y } : null);
  drawEmitter(ctx, aim, sourceY, false, false);
  drawContact(ctx, trace.first);
}
