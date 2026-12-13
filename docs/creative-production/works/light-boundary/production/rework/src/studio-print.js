var studioPrintBounds = Object.freeze({ x: 238, y: 202, w: 1124, h: 475 });

var [drawStudioPrint, drawStudioContact, studioPrintProject] = (() => {
  const plate = studioPrintBounds;
  const world = { x: 221, y: 146, w: 1290, h: 599 };
  const inks = {
    cyan: '181,211,225', blue: '181,211,225', dry: '181,211,225',
    amber: '241,198,160', wet: '241,198,160',
    violet: '200,191,230', split: '200,191,230',
  };
  const layerInks = [inks.dry, inks.wet, inks.split];
  const paperByDocument = new WeakMap();

  function unit(value) {
    return Math.max(0, Math.min(1, value));
  }

  function ease(value) {
    const position = unit(value);
    return position * position * (3 - 2 * position);
  }

  function pigment(color, alpha) {
    return `rgba(${color},${unit(alpha)})`;
  }

  function gradient(ctx, x1, y1, x2, y2, stops) {
    const paint = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const [position, color] of stops) paint.addColorStop(position, color);
    return paint;
  }

  function cutOutline(ctx, bounds, dx = 0, dy = 0) {
    const { x, y, w, h } = bounds;
    const cut = Math.min(w, h) * .091;
    ctx.beginPath();
    ctx.moveTo(x + dx, y + dy);
    ctx.lineTo(x + w - cut + dx, y + dy);
    ctx.lineTo(x + w + dx, y + cut + dy);
    ctx.lineTo(x + w + dx, y + h + dy);
    ctx.lineTo(x + dx, y + h + dy);
    ctx.closePath();
  }

  function texture(ctx) {
    const doc = ctx.canvas.ownerDocument;
    const cached = paperByDocument.get(doc);
    if (cached) return cached;
    const canvas = doc.createElement('canvas');
    canvas.width = 434;
    canvas.height = 227;
    const grain = canvas.getContext('2d');
    const pixels = grain.createImageData(canvas.width, canvas.height);
    let seed = 209989;
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (Math.imul(seed, 16807) + 1289) >>> 0;
      const tone = (seed >>> 27) & 1;
      pixels.data[i] = tone ? 255 : 48;
      pixels.data[i + 1] = tone ? 251 : 38;
      pixels.data[i + 2] = tone ? 240 : 31;
      pixels.data[i + 3] = (seed >>> 21) & 15;
    }
    grain.putImageData(pixels, 0, 0);
    paperByDocument.set(doc, canvas);
    return canvas;
  }

  function emulsion(ctx, bounds, lightOn) {
    const { x, y, w, h } = bounds;
    cutOutline(ctx, bounds);
    ctx.fillStyle = gradient(ctx, x, y, x + w * .84, y + h, [
      [0, '#111016f7'], [.31, '#23202bf5'], [.64, '#242735f4'], [1, '#141017fa'],
    ]);
    ctx.fill();
    ctx.save();
    ctx.clip();
    const lamp = ctx.createRadialGradient(x + w * .47, y + h * .48, 0,
      x + w * .47, y + h * .48, w * .56);
    lamp.addColorStop(0, pigment('161,191,224', .025 + .096 * lightOn));
    lamp.addColorStop(.63, pigment('151,174,207', .014 + .041 * lightOn));
    lamp.addColorStop(1, '#aebcc900');
    ctx.fillStyle = lamp;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha *= .48;
    ctx.drawImage(texture(ctx), x, y, w, h);
    ctx.restore();
    ctx.strokeStyle = gradient(ctx, x, y, x + w, y + h, [
      [0, '#e0d9cebc'], [.38, '#8a8697ad'], [.73, '#615966c6'], [1, '#c9b6a59e'],
    ]);
    ctx.lineWidth = h >= 150 ? 1.45 : .85;
    ctx.stroke();
    stroke(ctx, x + 2, y + h - 2, x + w - 2, y + h - 2, '#fcddc347', h >= 150 ? 1.3 : .6);
  }

  function printMap({ x, y, w, h }) {
    const scale = Math.min(w * .89 / world.w, h * .89 / world.h);
    const left = x + (w - world.w * scale) / 2;
    const top = y + (h - world.h * scale) / 2;
    return (u, v) => [left + (u - world.x) * scale, top + (v - world.y) * scale];
  }

  const mapMainPrint = printMap(plate);

  function projectOnPrint(u, v) {
    const [x, y] = mapMainPrint(u, v);
    return { x, y };
  }

  function stroke(ctx, x, y, u, v, paint, weight) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(u, v);
    ctx.lineWidth = weight;
    ctx.strokeStyle = paint;
    ctx.stroke();
  }

  function showWet(ctx, exposure, map, weight) {
    const wet = exposure.wet;
    if (!wet || !Number.isFinite(wet.left) || !Number.isFinite(wet.right)) return;
    const side = wet.side ?? exposure.side;
    if (side !== 'top' && side !== 'bottom') return;
    const surface = side === 'top' ? 230 : 656;
    const depth = Number.isFinite(wet.depth) ? wet.depth : 40;
    const [x, y] = map(wet.left, surface);
    const [u, v] = map(wet.right, surface + (side === 'top' ? -depth : depth));
    ctx.fillStyle = gradient(ctx, x, y, x, v + .06, [
      [0, pigment('218,156,122', .24 * weight)], [1, pigment('184,125,110', .055 * weight)],
    ]);
    ctx.fillRect(x, Math.min(y, v), u - x, Math.abs(y - v));
    ctx.setLineDash([5, 5]);
    stroke(ctx, x, y, u, y, pigment('244,182,142', .63 * weight), 1.2);
    ctx.setLineDash([]);
  }

  function footprint(ctx, bounds) {
    const map = bounds === plate ? mapMainPrint : printMap(bounds);
    const [x, y] = map(240, 230);
    const [u, v] = map(1300, 656);
    ctx.strokeStyle = '#d9d6e029';
    ctx.lineWidth = bounds.h >= 150 ? .9 : .65;
    ctx.strokeRect(x, y, u - x, v - y);
    return map;
  }

  function trace(ctx, exposure, index, bounds, map, weight) {
    if (!exposure) return;
    const ink = inks[exposure.hue] ?? layerInks[index % layerInks.length];
    const small = bounds.h < 150;
    showWet(ctx, exposure, map, weight);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ray of exposure.rays ?? []) {
      if (ray.power < .002 || ![ray.x1, ray.y1, ray.x2, ray.y2].every(Number.isFinite)) continue;
      const [x, y] = map(ray.x1, ray.y1);
      const [u, v] = map(ray.x2, ray.y2);
      const strength = Math.sqrt(unit(ray.power ?? 1)) * weight;
      const escaped = ray.kind === 'escape' || ray.kind === 'water';
      const color = escaped ? '227,152,117' : ink;
      if (!small) stroke(ctx, x, y, u, v, pigment(color, .095 * strength), escaped ? 13 : 11);
      stroke(ctx, x, y, u, v, pigment(color, .85 * strength), small ? 1.15 : escaped ? 2.35 : 3.35);
      if (!small) stroke(ctx, x, y, u, v, pigment('249,244,234', .78 * strength), escaped ? .65 : 1.22);
    }

    const arrivals = exposure.arrivals?.length ? exposure.arrivals
      : exposure.receiver?.branch && Number.isFinite(exposure.receiver.y)
        ? [{ x: exposure.receiver.branch.x2, y: exposure.receiver.branch.y2, power: exposure.receiver.power }]
        : [];
    for (const hit of arrivals) {
      if (!Number.isFinite(hit.x) || !Number.isFinite(hit.y)) continue;
      const [x, y] = map(hit.x, hit.y);
      const strength = Math.sqrt(unit(hit.power ?? 1)) * weight;
      const diameter = small ? 2.3 : 7.9;
      ctx.beginPath();
      ctx.arc(x, y, diameter * .5, 0, 2 * Math.PI);
      ctx.fillStyle = pigment('252,245,237', .97 * strength);
      ctx.fill();
      if (!small) {
        ctx.beginPath();
        ctx.arc(x, y, diameter * .96, 0, 2 * Math.PI);
        ctx.lineWidth = 1;
        ctx.strokeStyle = pigment(ink, .55 * strength);
        ctx.stroke();
        if (hit.sensor && weight >= .65) {
          ctx.save();
          ctx.font = '600 14px system-ui, sans-serif';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#f2e9f7';
          ctx.fillText(hit.sensor.toUpperCase(), x + 13, y - 1);
          ctx.restore();
        }
      }
    }
  }

  function drawContact(ctx, exposure, bounds) {
    ctx.save();
    ctx.fillStyle = '#221b1e37';
    cutOutline(ctx, bounds, 1, 2);
    ctx.fill();
    emulsion(ctx, bounds, 1);
    cutOutline(ctx, bounds);
    ctx.clip();
    const map = footprint(ctx, bounds);
    trace(ctx, exposure, 0, bounds, map, 1);
    ctx.restore();
  }

  function background(ctx, turnOn) {
    ctx.fillStyle = gradient(ctx, 120, 65, 1490, 924, [
      [0, '#302321'], [.46, '#1e191b'], [1, '#332521'],
    ]);
    ctx.fillRect(0, 0, 1600, 900);
    const baffle = ctx.createRadialGradient(801, 445, 130, 801, 445, 711);
    baffle.addColorStop(0, '#cf90613f');
    baffle.addColorStop(1, '#cf906100');
    ctx.fillStyle = baffle;
    ctx.fillRect(0, 0, 1600, 900);

    if (turnOn <= 0) return;
    ctx.save();
    ctx.globalAlpha = turnOn;
    ctx.fillStyle = gradient(ctx, 260, 138, 1320, 784, [[0, '#f3f0e9'], [.61, '#e7e3dd'], [1, '#dcd6cd']]);
    ctx.fillRect(0, 0, 1600, 900);
    ctx.fillStyle = gradient(ctx, plate.x, plate.y, plate.x + plate.w, plate.y + plate.h, [
      [0, '#fff9eea9'], [.49, '#fffdf9d5'], [1, '#ebe3da67'],
    ]);
    ctx.fillRect(plate.x - 18, plate.y - 13, plate.w + 36, plate.h + 26);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#80717c46';
    ctx.strokeRect(plate.x - 18, plate.y - 13, plate.w + 36, plate.h + 26);
    ctx.globalAlpha *= .39;
    ctx.drawImage(texture(ctx), 0, 0, 1600, 900);
    ctx.restore();
  }

  function plateShadow(ctx, turnOn) {
    ctx.save();
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 9;
    ctx.shadowColor = pigment('25,17,24', .54 - .15 * turnOn);
    cutOutline(ctx, plate, 1.5, 3.2);
    ctx.fillStyle = '#17141b59';
    ctx.fill();
    ctx.restore();
  }

  function fluidEdge(position, phase, swell, offset = 0) {
    const points = [];
    const crest = plate.x - 119 + position * (plate.w + 226) + offset;
    for (let k = 0; k <= 40; k++) {
      const y = plate.y + (plate.h + 24) * k / 40 - 12;
      const shear = (k - 20) * 4.4;
      const wave = Math.sin(k * .19 - phase * 2.5) * 14 + Math.sin(k * .46 + phase * 1.4) * 4;
      points.push([crest + shear + wave * swell, y]);
    }
    return points;
  }

  function follow(ctx, points) {
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
  }

  function underFluid(ctx, edge) {
    ctx.beginPath();
    follow(ctx, edge);
    ctx.lineTo(plate.x - 1, edge.at(-1)[1]);
    ctx.lineTo(plate.x - 1, edge[0][1]);
    ctx.closePath();
    ctx.clip();
  }

  function wetRidge(ctx, position, phase) {
    const near = fluidEdge(position, phase, 1);
    const far = fluidEdge(position, phase, 1, -53);
    ctx.beginPath();
    follow(ctx, near);
    for (const point of far.reverse()) ctx.lineTo(...point);
    ctx.closePath();
    const center = near[20][0];
    ctx.fillStyle = gradient(ctx, center - 95, 0, center + 30, 0, [
      [0, '#8b666400'], [.55, '#9c6d4f28'], [.84, '#f8eed9a6'], [1, '#fcf1dc0d'],
    ]);
    ctx.fill();
    ctx.beginPath();
    follow(ctx, near);
    ctx.lineWidth = 1.65;
    ctx.strokeStyle = '#fff4dfbb';
    ctx.stroke();
    ctx.beginPath();
    follow(ctx, fluidEdge(position, phase, .87, -10));
    ctx.lineWidth = .8;
    ctx.strokeStyle = '#785c4b58';
    ctx.stroke();
  }

  function selectedLayers(exposures, stack, finished) {
    if (!finished || !stack?.length) return exposures.map((exposure, index) => ({ exposure, index }));
    return stack.slice(-2).filter(index => exposures[index]).map(index => ({ index, exposure: exposures[index] }));
  }

  function composeTraces(ctx, exposures, stack, split, finished, map, density = 1) {
    const layers = selectedLayers(exposures, stack, finished);
    if (finished && stack?.length === 2 && layers.length === 2 && layers[0].index !== layers[1].index) {
      const boundary = plate.x + plate.w * split;
      ctx.save();
      ctx.beginPath();
      ctx.rect(boundary, plate.y, plate.w * (1 - split), plate.h);
      ctx.clip();
      trace(ctx, layers[0].exposure, layers[0].index, plate, map, 1);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(plate.x, plate.y, plate.w * split, plate.h);
      ctx.clip();
      ctx.fillStyle = '#526db740';
      ctx.fillRect(plate.x, plate.y, plate.w * split, plate.h);
      trace(ctx, layers[1].exposure, layers[1].index, plate, map, 1);
      ctx.restore();
      if (split > .002 && split < .998) {
        ctx.fillStyle = gradient(ctx, boundary - 4, 0, boundary + 14, 0, [
          [0, '#a4aace00'], [.20, '#c2c8f026'], [.22, '#eae5f1b3'], [.3, '#100d19ae'], [1, '#100d1900'],
        ]);
        ctx.fillRect(boundary - 4, plate.y, 18, plate.h);
      }
      return;
    }
    for (const { exposure, index } of layers) {
      trace(ctx, exposure, index, plate, map, density * (layers.length > 1 ? .81 : 1));
    }
  }

  function drawPrint(ctx, { time = 0, progress = 1, exposures = [], stack = [], split = .5, reduced = false } = {}) {
    const position = reduced ? 1 : unit(progress);
    const settle = ease(position / .24);
    const lift = ease((position - .74) / .24);
    const development = ease((position - .17) / .65);
    const cured = ease((position - .215) / .65);
    const lightOn = ease((position - .88) / .12);
    ctx.save();
    background(ctx, lightOn);
    ctx.translate(800 + (1 - settle) * 93, 439 - (1 - settle) * 58 - Math.sin(lift * Math.PI) * 15);
    ctx.transform(1 - .065 * (1 - settle), -.055 * (1 - settle), -.082 * (1 - settle), 1 - .1 * (1 - settle), 0, 0);
    ctx.translate(-800, -439);
    plateShadow(ctx, lightOn);
    emulsion(ctx, plate, lightOn);
    cutOutline(ctx, plate);
    ctx.clip();
    const map = footprint(ctx, plate);

    if (development > 0 && cured < 1) {
      ctx.save();
      underFluid(ctx, fluidEdge(development, time, 1));
      composeTraces(ctx, exposures, stack, split, false, map, .36);
      ctx.restore();
    }
    if (cured > 0) {
      ctx.save();
      if (cured < 1) underFluid(ctx, fluidEdge(cured, time, 1));
      composeTraces(ctx, exposures, stack, unit(split), position === 1, map);
      ctx.restore();
    }
    if (development > 0 && development < 1) wetRidge(ctx, development, time);
    ctx.restore();
  }

  return [drawPrint, drawContact, projectOnPrint];
})();
