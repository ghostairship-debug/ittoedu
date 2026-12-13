var drawLightMotion = (() => {
  const white = '240,248,255';
  const ink = {
    cyan: { line: '105,245,231', glow: '37,205,198', prism: '126,181,255' },
    amber: { line: '255,211,129', glow: '255,149,70', prism: '255,120,103' },
    violet: { line: '212,169,255', glow: '138,84,255', prism: '126,172,255' },
    liquid: { line: '148,230,255', glow: '76,164,246', prism: '171,170,255' },
  };
  const glass = { x: 240, y: 230, width: 1060, height: 426 };
  const circle = Math.PI * 2;
  const rgb = (color, alpha) => `rgba(${color},${alpha})`;
  const clamp = (value) => Math.min(1, Math.max(0, value));
  const phase = (value) => value - Math.floor(value);
  const easeOut = (value) => 1 - (1 - value) ** 3;
  const palette = (hue) => ink[hue] ?? ink.cyan;
  const rayPalette = (kind, hue) => {
    if (kind === 'escape') return ink.amber;
    if (kind === 'water' || kind === 'liquid') return ink.liquid;
    return palette(hue);
  };

  function line(ctx, x1, y1, x2, y2, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function arc(ctx, x, y, radius, start, end, color, width) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, radius, start, end);
    ctx.stroke();
  }

  function bloom(ctx, x, y, radius, color, intensity) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, rgb(color, intensity));
    light.addColorStop(.22, rgb(color, intensity * .57));
    light.addColorStop(.55, rgb(color, intensity * .16));
    light.addColorStop(1, rgb(color, 0));
    ctx.fillStyle = light;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function streak(ctx, x, y, heading, length, color, strength, width) {
    const dx = Math.cos(heading) * length;
    const dy = Math.sin(heading) * length;
    const light = ctx.createLinearGradient(x - dx, y - dy, x + dx, y + dy);
    light.addColorStop(0, rgb(color, 0));
    light.addColorStop(.44, rgb(color, strength * .46));
    light.addColorStop(.5, rgb(white, strength));
    light.addColorStop(.56, rgb(color, strength * .46));
    light.addColorStop(1, rgb(color, 0));
    line(ctx, x - dx, y - dy, x + dx, y + dy, light, width);
  }

  function joinRays(rays) {
    const nodes = [];
    for (const ray of rays) {
      const dx = ray.x2 - ray.x1;
      const dy = ray.y2 - ray.y1;
      const length = Math.hypot(dx, dy);
      if (length < .1) continue;
      const upstream = nodes.find(node => Math.abs(node.x2 - ray.x1) < 1 && Math.abs(node.y2 - ray.y1) < 1);
      const offset = upstream ? upstream.offset + upstream.length : 0;
      nodes.push({ ...ray, length, offset, ux: dx / length, uy: dy / length });
    }
    return nodes;
  }

  function traceGuides(ctx, rays, time, strength, hue) {
    // Each branch inherits the upstream distance so the glint crosses a join without restarting.
    const stride = 278;
    for (const ray of joinRays(rays)) {
      const tint = rayPalette(ray.kind, hue);
      const power = Math.sqrt(clamp(ray.power)) * strength;
      const first = phase((time * 134 - ray.offset) / stride) * stride;
      for (let distance = first; distance < ray.length; distance += stride) {
        const x = ray.x1 + ray.ux * distance;
        const y = ray.y1 + ray.uy * distance;
        const tail = Math.min(23, distance);
        if (tail < .1) continue;
        const x0 = x - ray.ux * tail;
        const y0 = y - ray.uy * tail;
        const fade = ctx.createLinearGradient(x0, y0, x, y);
        fade.addColorStop(0, rgb(tint.glow, 0));
        fade.addColorStop(.69, rgb(tint.line, power * .22));
        fade.addColorStop(1, rgb(white, power * .71));
        line(ctx, x0, y0, x, y, fade, 2.3);
        bloom(ctx, x, y, 7, tint.line, power * .22);
      }
    }
  }

  function guideContacts(ctx, events, time, strength, hue) {
    for (const contact of events) {
      if (contact.type !== 'tir' && contact.type !== 'split') continue;
      const tint = contact.type === 'tir' ? palette(hue) : contact.wet ? ink.liquid : ink.amber;
      const intensity = Math.sqrt(clamp(contact.power)) * strength;
      const breathe = .82 + Math.sin(time * 2.4 + contact.x * .017) * .18;
      bloom(ctx, contact.x, contact.y, 13, tint.line, intensity * .33 * breathe);
    }
  }

  function drawPulse(ctx, pulse, strength, reduced, fallbackHue) {
    const { x, y, trail = [], power = 1 } = pulse;
    const tint = palette(pulse.hue ?? fallbackHue);
    const intensity = Math.sqrt(clamp(power)) * strength;
    if (intensity <= .01) return;

    if (!reduced) {
      for (let index = 1; index < trail.length; index++) {
        const rear = trail[index - 1];
        const tip = trail[index];
        const portion = Math.min(clamp(rear.a ?? 1), clamp(tip.a ?? 1));
        if (portion <= .015) continue;
        const brightness = portion ** 1.6 * intensity;
        const local = palette(tip.hue ?? pulse.hue ?? fallbackHue);
        line(ctx, rear.x, rear.y, tip.x, tip.y, rgb(local.glow, brightness * .083), 24 * portion + 5);
        line(ctx, rear.x, rear.y, tip.x, tip.y, rgb(local.line, brightness * .36), 8.8 * portion + 1);
        line(ctx, rear.x, rear.y, tip.x, tip.y, rgb(white, brightness * .62), 1.6 + 2.4 * portion);
      }
    }

    const tail = trail.findLast(point => Math.hypot(x - point.x, y - point.y) > 1);
    const heading = Number.isFinite(pulse.heading) ? pulse.heading : tail ? Math.atan2(y - tail.y, x - tail.x) : 0;
    bloom(ctx, x, y, reduced ? 21 : 39, tint.glow, intensity * .67);
    bloom(ctx, x, y, 12, tint.line, intensity * .86);
    if (!reduced) {
      streak(ctx, x, y, heading, 27, tint.line, intensity * .75, 3.8);
      streak(ctx, x, y, heading + Math.PI / 2, 14, tint.prism, intensity * .78, 1.3);
    }
    ctx.fillStyle = rgb(white, intensity);
    ctx.beginPath();
    ctx.ellipse(x, y, reduced ? 3 : 7, 2.75, heading, 0, circle);
    ctx.fill();
  }

  function flashInterface(ctx, contact, tint, strength) {
    const { x, y, kind, heading } = contact;
    const progress = clamp(contact.age / .66);
    const first = strength * Math.exp(-contact.age * 11);
    const envelope = strength * (1 - progress) ** 2;
    const isLongSide = Math.min(Math.abs(y - glass.y), Math.abs(y - glass.y - glass.height)) < 3;
    const tangent = isLongSide ? 0 : Math.PI / 2;
    const guideHeading = Number.isFinite(heading) ? heading : y < glass.y + glass.height / 2 ? Math.PI / 3 : -Math.PI / 3;

    bloom(ctx, x, y, 39, tint.glow, first * .83);
    streak(ctx, x, y, tangent, 16 + easeOut(progress) * 102, tint.line, envelope * .65, 2.1);
    streak(ctx, x, y, tangent + Math.PI / 2, 17, tint.prism, first * .82, 1.15);
    if (kind === 'end') return;

    ctx.save();
    if (kind === 'tir') {
      ctx.beginPath();
      ctx.rect(glass.x, glass.y, glass.width, glass.height);
      ctx.clip();
    }
    const spreadDirection = kind === 'blocked' ? guideHeading + Math.PI : guideHeading;
    const spread = kind === 'blocked' ? 1.04 : .72;
    for (let i = 0; i < 3; i++) {
      const age = (contact.age - i * .047) / .49;
      if (age < 0 || age >= 1) continue;
      arc(ctx, x, y, 6.5 + easeOut(age) * (54 - 9 * i), spreadDirection - spread, spreadDirection + spread,
        rgb(i === 0 ? tint.line : tint.prism, strength * (1 - age) ** 2 * (.6 - .14 * i)), 1.7 - .33 * i);
    }
    ctx.restore();
  }

  function pulseContacts(ctx, contacts, strength, fallbackHue) {
    for (const contact of contacts) {
      if (contact.age < 0 || contact.age > .68) continue;
      const tint = contact.kind === 'blocked' ? ink.amber : palette(contact.hue ?? fallbackHue);
      const power = Math.sqrt(clamp(contact.power ?? 1)) * strength;
      if (power > .01) flashInterface(ctx, contact, tint, power);
    }
  }

  function receiverWave(ctx, hit, reduced, fallbackHue) {
    const { x, y, age = 0, power = 1 } = hit;
    if (age < 0 || age > 1.18) return;
    const tint = palette(hit.hue ?? fallbackHue);
    const strength = Math.sqrt(clamp(power));
    const head = Number.isFinite(hit.heading) ? hit.heading : 0;
    const flash = Math.exp(-age * 6.3) * strength;
    bloom(ctx, x, y, reduced ? 19 : 63, tint.glow, flash * .78);
    bloom(ctx, x, y, 15, tint.line, flash * .92);
    if (reduced) return;

    const travel = easeOut(clamp(age / .85));
    streak(ctx, x, y, head + Math.PI / 2, 19 + 58 * travel, tint.line, flash * .84, 2.7);
    for (let i = 0; i < 4; i++) {
      const localTime = (age - i * .075) / .81;
      if (localTime < 0 || localTime >= 1) continue;
      const reach = easeOut(localTime) * (66 - 8 * i);
      const alpha = (1 - localTime) ** 2 * strength * (.57 - .094 * i);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(head);
      ctx.scale(.42 + i * .08, 1);
      arc(ctx, 0, 0, 5 + reach, -1.42, 1.42, rgb(i % 2 ? tint.prism : tint.line, alpha), 2.6 - i * .38);
      ctx.restore();
    }
  }

  function pourCutover(ctx, ray) {
    const { x1, y1, x2, y2, age, power } = ray;
    if (age < 0 || age > .86) return;
    const tint = ink.liquid;
    const strength = (1 - age / .86) ** 2 * Math.sqrt(clamp(power));
    const travel = easeOut(clamp(age / .43));
    const x = x1 + (x2 - x1) * travel;
    const y = y1 + (y2 - y1) * travel;
    const heading = Math.atan2(y2 - y1, x2 - x1);
    const trail = ctx.createLinearGradient(x1, y1, x, y);
    trail.addColorStop(0, rgb(tint.line, strength * .24));
    trail.addColorStop(.58, rgb(tint.line, strength * .46));
    trail.addColorStop(1, rgb(white, strength));
    line(ctx, x1, y1, x, y, trail, 4.7);
    bloom(ctx, x, y, 24, tint.glow, strength * .72);
    flashInterface(ctx, { x: x1, y: y1, age, heading, kind: 'split' }, tint, strength);
  }

  return function drawLightMotion(ctx, state) {
    const { active = true, rays = [], events = [], contacts = [], time = 0,
      beamAlpha = 1, hue = 'cyan', pulse, pulses, split, hit, hits, reduced } = state;
    const traveling = pulses?.length ? pulses : pulse ? [pulse] : [];
    const arrivals = hits?.length ? hits : hit ? [hit] : [];
    const strength = clamp(beamAlpha);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    if (active && !reduced && strength > .02) {
      traceGuides(ctx, rays, time, strength * (traveling.length ? .28 : 1), hue);
      guideContacts(ctx, events, time, strength * (traveling.length ? .33 : 1), hue);
    }
    if (!reduced && strength > .02) {
      if (split) pourCutover(ctx, split);
      pulseContacts(ctx, contacts, strength, hue);
    }
    for (const shot of traveling) drawPulse(ctx, shot, strength, reduced, hue);
    for (const arrival of arrivals) receiverWave(ctx, arrival, reduced, hue);
    ctx.restore();
  };
})();
