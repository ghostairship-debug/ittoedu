var drawOpticalNegative = (() => {
  const face = [[278, 244], [1287, 219], [1323, 242], [1323, 613], [1297, 640], [320, 666], [278, 638]];
  const emulsion = [[311, 280], [1288, 253], [1288, 600], [311, 629]];
  const pigments = {
    cyan: { base: '67,203,199', core: '202,254,230' },
    amber: { base: '237,136,80', core: '255,218,164' },
    violet: { base: '149,127,245', core: '229,214,255' },
    rose: { base: '229,111,159', core: '255,192,224' },
  };
  const order = ['cyan', 'amber', 'violet', 'rose'];
  const keys = ['first', 'second', 'third', 'fourth'];
  const tau = Math.PI * 2;
  const layerTransitions = new WeakMap();
  let grain;

  const unit = value => Math.max(0, Math.min(1, value));
  const eased = value => { const v = unit(value); return v * v * (3 - 2 * v); };
  const rgba = (color, opacity) => `rgba(${color},${unit(opacity)})`;

  function poly(ctx, points, close = false) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    if (close) ctx.closePath();
  }

  function line(ctx, points, color, width = 1) {
    poly(ctx, points);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function fill(ctx, points, color) {
    poly(ctx, points, true);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function linear(ctx, x1, y1, x2, y2, stops) {
    const ramp = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const [at, color] of stops) ramp.addColorStop(at, color);
    return ramp;
  }

  function light(ctx, x, y, rx, ry, color, opacity, rotation = 0) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.scale(rx, ry);
    const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    bloom.addColorStop(0, rgba(color, opacity));
    bloom.addColorStop(.28, rgba(color, opacity * .45));
    bloom.addColorStop(.66, rgba(color, opacity * .09));
    bloom.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function makeGrain(ctx) {
    const texture = ctx.canvas.ownerDocument.createElement('canvas');
    texture.width = 512;
    texture.height = 248;
    const painter = texture.getContext('2d');
    const pixels = painter.createImageData(texture.width, texture.height);
    let seed = 13833;
    function next() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      const silver = next() > .58;
      pixels.data[offset] = silver ? 223 : 2;
      pixels.data[offset + 1] = silver ? 230 : 5;
      pixels.data[offset + 2] = silver ? 219 : 17;
      pixels.data[offset + 3] = Math.round(next() ** 3 * (silver ? 48 : 108));
    }
    painter.putImageData(pixels, 0, 0);
    return texture;
  }

  function darkroom(ctx, selected, time, reduced) {
    ctx.fillStyle = linear(ctx, 0, 0, 990, 900, [[0, '#100d16'], [.46, '#07101a'], [1, '#08090f']]);
    ctx.fillRect(0, 0, 1600, 900);
    light(ctx, 1477, 255, 598, 480, selected.base, .083);
    light(ctx, 493, 534, 730, 234, '43,106,135', .12, -.11);
    light(ctx, 17, 393, 360, 350, '144,44,48', .15);
    light(ctx, 802, 683, 640, 65, '0,0,0', .89);
    const drift = reduced ? 0 : Math.sin(time * .63) * 9;
    line(ctx, [[0, 724], [720, 695], [1600, 673]], '#a6bbd018', 1.1);
    light(ctx, 1498, 654 + drift, 142, 23, selected.base, .08, -.25);
  }

  function tray(ctx, transfer) {
    const points = [[246, 247], [1302, 211], [1361, 251], [1353, 638], [1305, 686], [305, 703], [240, 654]];
    light(ctx, 801, 643, 618, 160, '0,0,0', .82);
    ctx.save();
    ctx.globalAlpha = .4 + .6 * transfer;
    fill(ctx, points.map(([x, y]) => [x, y + 7]), '#020407');
    fill(ctx, points, linear(ctx, 340, 200, 943, 735,
      [[0, '#3d3c42'], [.09, '#171c24'], [.37, '#0a0d15'], [.71, '#121b27'], [.95, '#222631'], [1, '#423636']]));
    line(ctx, [...points, points[0]], '#b3c8d637', 1.7);
    line(ctx, [[240, 652], [308, 700], [1302, 682], [1351, 636]], '#59778e63', 2);
    line(ctx, [[246, 251], [1300, 215], [1357, 254]], '#aebfc969', 1.4);
    ctx.restore();
  }

  function plate(ctx, developed, selected) {
    const underside = face.map(([x, y]) => [x + 4, y + 12]);
    fill(ctx, underside, '#121a22');
    fill(ctx, [[278, 638], [320, 666], [1297, 640], [1323, 613], [1327, 625], [1301, 652], [324, 678], [282, 650]],
      linear(ctx, 285, 670, 1320, 636, [[0, '#243c4b'], [.15, '#556576'], [.19, '#182d38'], [.65, '#2b4552'], [1, '#171723']]));
    line(ctx, [[324, 676], [1302, 650], [1325, 627]], '#c0d4de69', 1.3);
    fill(ctx, face, linear(ctx, 312, 231, 729, 667, [
      [0, '#53616a'], [.037, '#25292f'], [.318, '#130e16'], [.61, '#1a2833'], [.877, '#16242e'], [1, '#40535b'],
    ]));
    line(ctx, [...face, face[0]], '#ced7d8a8', 1.7);
    line(ctx, [[279, 246], [1287, 222], [1320, 243]], '#e2d5d8b8', 1.1);

    ctx.save();
    poly(ctx, emulsion, true);
    ctx.clip();
    ctx.fillStyle = linear(ctx, 330, 220, 1260, 660, [
      [0, '#10232d'], [.28, '#131f30'], [.58, '#141c2d'], [.86, '#0a1722'], [1, '#0b1e24'],
    ]);
    ctx.fillRect(302, 244, 1000, 395);
    light(ctx, 621, 221, 632, 175, '101,108,142', .4, -.03);
    light(ctx, 567, 571, 413, 234, '52,151,154', .16 + .06 * developed, .4);
    light(ctx, 1105, 452, 409, 216, selected.base, .13 * developed, -.17);
    light(ctx, 1296, 570, 469, 158, '5,8,19', .76, -.35);
    light(ctx, 296, 393, 175, 226, '159,55,70', .23, -.22);
    fill(ctx, [[430, 255], [668, 252], [945, 633], [837, 638]], linear(ctx, 596, 340, 793, 477,
      [[0, '#9bd5f300'], [.28, '#b1d3df06'], [.52, '#e9cddb13'], [1, '#a9cefe00']]));
    fill(ctx, [[740, 235], [830, 233], [1134, 632], [1044, 642]], linear(ctx, 725, 349, 1079, 486,
      [[0, '#649acc00'], [.44, '#def5fe0f'], [.65, '#a2c8ff04'], [1, '#709ade00']]));
    grain ??= makeGrain(ctx);
    ctx.globalAlpha = .36;
    ctx.drawImage(grain, 306, 245, 989, 400);
    ctx.restore();
    line(ctx, [...emulsion, emulsion[0]], '#81a8bc47', 1);
    line(ctx, [[301, 294], [301, 600]], '#e1bc9f51', 1.1);
    line(ctx, [[1298, 268], [1298, 594]], '#a4e7e64e', 1.1);
  }

  function onPlate(x, y) {
    const longitudinal = (x - 240) / 1220;
    return [345 + 917 * longitudinal, 303 + 291 * ((y - 230) / 426) - 26 * longitudinal];
  }

  function traceSource(exposure, index) {
    const rays = (exposure.rays ?? []).filter(ray => (
      ray.power > .002 && [ray.x1, ray.y1, ray.x2, ray.y2].every(Number.isFinite)
    ));
    return { rays, tone: pigments[exposure.hue] ?? pigments[order[index]] };
  }

  function halation(ctx, x, y, tone, strength, gleam) {
    light(ctx, x, y, 83, 24, tone.base, .21 * strength, -.09);
    light(ctx, x, y, 32, 33, tone.base, .48 * strength);
    light(ctx, x, y, 13, 12, tone.core, .59 * strength);
    line(ctx, [[x - 10, y], [x + 10, y]], rgba(tone.core, .68 * strength), .8);
    line(ctx, [[x, y - 7], [x, y + 7]], rgba(tone.core, .6 * strength), .8);
    if (gleam > 0) {
      ctx.beginPath();
      ctx.ellipse(x, y, 12 + 67 * gleam, 5 + 26 * gleam, -.1, 0, tau);
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = rgba(tone.core, .52 * strength * (1 - gleam));
      ctx.stroke();
    }
  }

  function trace(ctx, exposure, index, weight, development, cursor, scan) {
    if (weight <= 0) return;
    const { rays, tone } = traceSource(exposure, index);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const ray of rays) {
      const start = onPlate(ray.x1, ray.y1);
      const end = onPlate(ray.x2, ray.y2);
      const useful = ray.kind === 'glass' || ray.kind === 'output';
      const power = Math.sqrt(unit(ray.power)) * weight * (useful ? 1 : .28);
      const path = [start, end];
      if (!useful) ctx.setLineDash([1.5, 5]);
      line(ctx, path, rgba(tone.base, .065 * power), 23 + 5 * weight);
      line(ctx, path, rgba(tone.base, .21 * power), 8 + 3 * weight);
      line(ctx, path, rgba(tone.base, .68 * power), 3.6);
      line(ctx, path, rgba(tone.core, .94 * power), 1.6);
      ctx.setLineDash([]);
      if (useful && scan && Math.abs(end[0] - start[0]) > 1) {
        const across = (scan.x - start[0]) / (end[0] - start[0]);
        if (across >= 0 && across <= 1) {
          light(ctx, scan.x, start[1] + across * (end[1] - start[1]), 36, 13,
            tone.core, .53 * power * scan.strength, Math.atan2(end[1] - start[1], end[0] - start[0]));
        }
      }

      // Only marks genuine turns at the two long surfaces of the simulated slab.
      const turns = ray.kind === 'glass' && ray.power > .4 &&
        (Math.abs(ray.y2 - 230) < .06 || Math.abs(ray.y2 - 656) < .06) &&
        rays.some(next => next.kind === 'glass' && Math.hypot(next.x1 - ray.x2, next.y1 - ray.y2) < .1 && next.power > .35);
      if (turns) {
        const pass = development < 1 ? unit((cursor - end[0]) / 133) : 0;
        halation(ctx, ...end, tone, power * .63, pass);
      }
      if (ray.kind === 'output' && ray.power > .35 && Number.isFinite(exposure.receiver?.y) &&
        Math.abs(ray.y2 - exposure.receiver.y) < .1) {
        const pass = development < 1 ? unit((cursor - end[0]) / 145) : 0;
        halation(ctx, ...end, tone, power, pass);
      }
    }
    ctx.restore();
  }

  function fluidFront(dev, time) {
    const reach = 251 + dev * 1156;
    const edge = [];
    for (let y = 190; y <= 710; y += 13) {
      const crest = Math.sin(y * .014 - 1.8 * time) * 17 + Math.sin(y * .038 + 2.1 * time) * 6;
      const diagonal = .21 * (y - 451);
      edge.push([reach + diagonal + crest, y]);
    }
    return edge;
  }

  function layerMix(ctx, count, selection, time, interactive) {
    const destination = Array.from({ length: count }, (_, i) => selection < 0 || i === selection ? 1 : .095);
    let state = layerTransitions.get(ctx);
    if (!interactive || !state || count !== state.weights.length || time < state.time) {
      layerTransitions.set(ctx, { weights: destination, before: destination, selection, time, started: null });
      return { weights: destination, scan: null };
    }
    if (selection !== state.selection) {
      state = { weights: state.weights, before: state.weights, selection, time, started: time };
      layerTransitions.set(ctx, state);
    }
    state.time = time;
    if (state.started === null) return { weights: state.weights, scan: null };
    const age = time - state.started;
    const blend = eased(age / .46);
    state.weights = destination.map((weight, i) => state.before[i] + (weight - state.before[i]) * blend);
    const sweep = unit(age / 1.06);
    return {
      weights: state.weights,
      scan: selection < 0 || sweep >= 1 ? null : { x: 319 + 972 * sweep, strength: Math.sin(Math.PI * sweep) },
    };
  }

  function develop(ctx, exposures, selection, progress, time, reduced) {
    const { weights, scan } = layerMix(ctx, exposures.length, selection, time, progress === 1 && !reduced);
    if (!progress) return;
    const edge = fluidFront(progress, time);
    ctx.save();
    poly(ctx, emulsion, true);
    ctx.clip();
    if (progress < 1) {
      ctx.save();
      poly(ctx, [[220, 190], ...edge, [220, 710]], true);
      ctx.clip();
    }
    const cursor = edge[20][0];
    exposures.forEach((exposure, index) => {
      trace(ctx, exposure, index, weights[index], progress, cursor, index === selection ? scan : null);
    });
    if (progress < 1) {
      ctx.restore();
      ctx.globalCompositeOperation = 'screen';
      const wet = linear(ctx, cursor - 350, 0, cursor + 92, 0, [[0, '#23458b00'], [.65, '#4b9db81b'], [.86, '#b1f3e85c'], [1, '#86c9d500']]);
      const across = distance => edge.map(([x, y]) => [x - distance, y]);
      fill(ctx, [...across(81), ...across(-10).reverse()], wet);
      line(ctx, across(28), '#8ee1ff4a', 1.7);
      line(ctx, edge, '#a0ffeaba', 1.7);
      line(ctx, across(6), '#90b9ff52', 2.7);
      if (!reduced) {
        for (let i = 0; i < 27; i++) {
          const band = edge[2 + (i * 7) % (edge.length - 3)];
          const drift = 5 + ((i * 23 + time * 20) % 88);
          ctx.beginPath();
          ctx.ellipse(band[0] - drift, band[1] + Math.sin(i * 2 + time) * 4, 1.2 + (i % 4) * .35, 1.5 + (i % 5) * .2, -.31, 0, tau);
          ctx.strokeStyle = rgba('145,230,247', .14 + .21 * (1 - drift / 93));
          ctx.lineWidth = .67;
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  return function drawOpticalNegative(ctx, state) {
    const { reduced = false, backdrop = true, detail = 'all' } = state;
    const exposures = (state.exposures ?? []).filter(Boolean).slice(0, 4);
    const time = Number.isFinite(state.time) && !reduced ? state.time : 0;
    const progress = reduced ? 1 : unit(state.progress ?? 0);
    const initialized = eased(progress / .3);
    const developed = eased((progress - .14) / .83);
    const requested = keys.indexOf(detail);
    const selection = requested < exposures.length ? requested : -1;
    const tone = pigments[exposures[selection]?.hue] ?? pigments[order[selection]] ?? pigments.cyan;
    ctx.save();
    if (backdrop) darkroom(ctx, tone, time, reduced);
    tray(ctx, initialized);
    ctx.translate(790 + (1 - initialized) * 81, 447 - (1 - initialized) * 53);
    ctx.transform(.91 + .09 * initialized, -.106 * (1 - initialized), -.19 * (1 - initialized), .73 + .27 * initialized, 0, 0);
    ctx.translate(-790, -447);
    plate(ctx, developed, tone);
    develop(ctx, exposures, selection, developed, time, reduced);
    ctx.globalCompositeOperation = 'screen';
    const settling = (1 - initialized) * .26;
    light(ctx, 351, 263, 180, 42, '150,218,236', .29 + settling, -.12);
    light(ctx, 1257, 648, 199, 20, tone.base, .36 * developed, -.09);
    light(ctx, 296, 625, 93, 41, '240,123,111', .22);
    ctx.restore();
  };
})();
