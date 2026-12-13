const motionBackdrop = new Image();
motionBackdrop.src = '__MACRO__';
const transitionPalettes = {
  prism: { base: '#0a181b', clear: '#b2fcf2', edge: '#e9fff5', shade: '#123934', width: 162 },
  shutter: { base: '#192320', clear: '#b7cec2', edge: '#e0ede5', shade: '#314b42', width: 116 },
  liquid: { base: '#241b0e', clear: '#f6cd86', edge: '#fff0ba', shade: '#5a4325', width: 196 },
  paper: { base: '#ddd8c6', clear: '#fff1cf', edge: '#fff9e5', shade: '#a39883', width: 225 },
  applications: { base: '#102019', clear: '#b2e2ca', edge: '#ebfff0', shade: '#325548', width: 135 },
};

function curvedBoundary(ctx, x, height, material) {
  switch (material) {
    case 'liquid':
      ctx.bezierCurveTo(x + 34, height * .23, x - 95, height * .48, x - 16, height * .69);
      ctx.quadraticCurveTo(x + 41, height * .85, x + 71, height + 4);
      break;
    case 'paper':
      ctx.bezierCurveTo(x + 102, height * .18, x + 6, height * .64, x - 95, height + 4);
      break;
    case 'shutter':
      ctx.lineTo(x - 56, height + 4);
      break;
    case 'applications':
      ctx.lineTo(x - 238, height + 4);
      break;
    default:
      ctx.lineTo(x - 141, height + 4);
  }
}

function materialPath(ctx, x, height, material, close = true) {
  ctx.beginPath();
  if (close) { ctx.moveTo(-5, -4); ctx.lineTo(x, -4); }
  else ctx.moveTo(x, -4);
  curvedBoundary(ctx, x, height, material);
  if (close) { ctx.lineTo(-5, height + 4); ctx.closePath(); }
}

function drawShutterMaterial(ctx, material, x, width, height, coverage, palette) {
  ctx.save();
  materialPath(ctx, x, height, material);
  ctx.clip();
  ctx.fillStyle = palette.base;
  ctx.fillRect(0, 0, width, height);
  if (material === 'prism' && motionBackdrop.naturalWidth > 0) {
    const w = width * 1.60;
    const h = w * motionBackdrop.naturalHeight / motionBackdrop.naturalWidth;
    ctx.globalAlpha = .86;
    ctx.drawImage(motionBackdrop, (coverage - 1) * width * .28 - w * .22, (height - h) * .62, w, h);
    ctx.globalAlpha = 1;
  }
  const body = gradient(ctx, [x - 470, height * .72, x + 25, height * .28], [
    [0, '#00000000'], [.48, palette.shade + '25'], [.81, palette.shade + 'b2'], [.94, palette.clear + '63'], [1, palette.edge + '0c'],
  ]);
  ctx.fillStyle = body;
  ctx.fillRect(0, 0, width, height);
  if (material === 'shutter' || material === 'paper') {
    const metal = material === 'shutter';
    ctx.fillStyle = ctx.createPattern(noise, 'repeat');
    ctx.globalAlpha = metal ? .7 : .48;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
    for (let y = metal ? 24 : 62; y < height; y += metal ? 4 : 11) {
      stroke(ctx, 0, y, x, y, y % 3 ? '#cae7da16' : '#0002', y % 7 === 0 ? 1.6 : 1);
    }
    if (!metal) {
      const corner = clamp(x - 410, -330, width);
      round(ctx, corner, 51, 319, 147, 2, '#303c32', '#526354');
      stroke(ctx, corner + 22, 128, corner + 306, 81, '#b8efd7ba', 1.8);
    }
  }
  ctx.restore();
}

function paintTransition(canvas, ctx, coverage, direction, material) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const pixels = { width: Math.max(1, Math.round(w * dpr)), height: Math.max(1, Math.round(h * dpr)) };
  if (canvas.width !== pixels.width || canvas.height !== pixels.height) {
    canvas.width = pixels.width;
    canvas.height = pixels.height;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (coverage <= .00001) return;
  if (direction < 0) { ctx.translate(w, 0); ctx.scale(-1, 1); }
  const palette = transitionPalettes[material];
  const x = material === 'applications' ? -263 + (w + 526) * coverage : -225 + (w + 450) * coverage;
  ctx.save();
  materialPath(ctx, x, h, material);
  ctx.shadowBlur = 35;
  ctx.shadowColor = '#020908eb';
  ctx.shadowOffsetX = 23;
  ctx.fillStyle = palette.base;
  ctx.fill();
  ctx.restore();
  drawShutterMaterial(ctx, material, x, w, h, coverage, palette);
  const edge = gradient(ctx, [0, 0, 0, h], [
    [0, palette.clear + '1b'], [.16, palette.clear + 'a2'], [.39, palette.edge + 'f4'],
    [.51, palette.clear + '5b'], [.74, palette.edge + 'ef'], [1, palette.clear + '2a'],
  ]);
  for (const [offset, lineWidth, paint] of [[-34, 14, palette.shade + '8f'], [-18, 6, palette.clear + '48'], [0, 1.65, edge], [4, 1, palette.edge + '57']]) {
    materialPath(ctx, x + offset, h, material, false);
    ctx.strokeStyle = paint;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
  if (material === 'liquid') {
    for (const [offset, y, opacity] of [[-45, .20, '39'], [-70, .39, '6d'], [-88, .55, '45'], [-50, .77, '66']]) {
      glow(ctx, x + offset, h * y, 29, '#ffe6b7' + opacity, '#e9b9702a');
    }
  }
}
