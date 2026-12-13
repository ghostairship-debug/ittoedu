var drawLightMotion = (() => {
  const cyan = '108,238,227';
  const water = '125,200,255';
  const gold = '255,200,120';
  const white = '229,255,250';
  const glass = { x: 240, y: 230, width: 1060, height: 426 };
  const fullCircle = Math.PI * 2;

  const color = (channels, alpha) => `rgba(${channels},${alpha})`;
  const unit = (value) => Math.max(0, Math.min(1, value));
  const cycle = (value) => value - Math.floor(value);
  const near = (x1, y1, x2, y2) => Math.abs(x1 - x2) < 1 && Math.abs(y1 - y2) < 1;
  const rayTint = (kind) => kind === 'water' ? water : kind === 'escape' ? gold : cyan;

  function stroke(ctx, x1, y1, x2, y2, pigment, width) {
    ctx.strokeStyle = pigment;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function arc(ctx, x, y, radius, start, end, pigment, width) {
    ctx.strokeStyle = pigment;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.arc(x, y, radius, start, end);
    ctx.stroke();
  }

  function glow(ctx, x, y, radius, tint, opacity) {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, color(tint, opacity));
    light.addColorStop(0.25, color(tint, opacity * 0.46));
    light.addColorStop(1, color(tint, 0));
    ctx.fillStyle = light;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function measureRays(rays) {
    const segments = [];
    for (const ray of rays) {
      const dx = ray.x2 - ray.x1;
      const dy = ray.y2 - ray.y1;
      const length = Math.hypot(dx, dy);
      if (length < 0.1) continue;
      const upstream = segments.find((segment) => near(segment.x2, segment.y2, ray.x1, ray.y1));
      const offset = upstream ? upstream.offset + upstream.length : 0;
      segments.push({ ...ray, length, offset, ux: dx / length, uy: dy / length });
    }
    return segments;
  }

  function drawFlow(ctx, segments, time, strength) {
    const spacing = 238;
    for (const ray of segments) {
      const tint = rayTint(ray.kind);
      const intensity = Math.sqrt(unit(ray.power)) * strength * (ray.kind === 'escape' ? 0.52 : 1);
      const first = cycle((time * 122 - ray.offset) / spacing) * spacing;
      for (let distance = first; distance < ray.length; distance += spacing) {
        const x = ray.x1 + ray.ux * distance;
        const y = ray.y1 + ray.uy * distance;
        const tail = Math.min(31, distance);
        if (tail > 0.5) {
          const rearX = x - ray.ux * tail;
          const rearY = y - ray.uy * tail;
          const fade = ctx.createLinearGradient(rearX, rearY, x, y);
          fade.addColorStop(0, color(tint, 0));
          fade.addColorStop(0.72, color(tint, 0.24 * intensity));
          fade.addColorStop(1, color(white, 0.88 * intensity));
          stroke(ctx, rearX, rearY, x, y, fade, 2.2);
        }
        glow(ctx, x, y, 8, tint, 0.38 * intensity);
      }
    }
  }

  function drawBoundaryFan(ctx, x, y, ray, phase, strength) {
    const reflected = ray.kind === 'glass';
    const tint = rayTint(ray.kind);
    const magnitude = Math.sqrt(unit(ray.power)) * strength;
    if (magnitude <= 0) return;
    const heading = Math.atan2(ray.uy, ray.ux);
    if (reflected) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(glass.x, glass.y, glass.width, glass.height);
      ctx.clip();
    }

    // The fan follows an actual outgoing ray. The glass clips inward wavefronts.
    const spread = reflected ? 0.74 : 0.21;
    const fanOpacity = reflected ? 0.46 : 0.22;
    const reach = Math.min(ray.length, reflected ? 45 : 26);
    for (let index = 0; index < 2; index++) {
      const age = cycle(phase + index * 0.5);
      const radius = reach * (0.15 + age * 0.85);
      const envelope = Math.sin(Math.PI * age) * (1 - age);
      arc(ctx, x, y, radius, heading - spread, heading + spread,
        color(tint, envelope * magnitude * fanOpacity), 1.1);
    }

    for (let index = 0; index < 4; index++) {
      const age = cycle(phase + index * 0.19);
      const direction = heading + (index - 1.5) * spread * 0.47;
      const ux = Math.cos(direction);
      const uy = Math.sin(direction);
      const distance = reach * (0.08 + age * 0.67);
      const opacity = Math.sin(Math.PI * age) * (1 - age) * magnitude * fanOpacity;
      const headX = x + ux * distance;
      const headY = y + uy * distance;
      const tail = 1.8 + (1 - age) * 4.3;
      stroke(ctx, headX - ux * tail, headY - uy * tail, headX, headY, color(white, opacity), 1);
    }

    if (reflected) ctx.restore();
  }

  function drawBoundary(ctx, contact, segments, phase, strength) {
    const { x, y, type, power } = contact;
    const reflected = segments.find((ray) => ray.kind === 'glass' && near(x, y, ray.x1, ray.y1));
    const transmitted = segments.find((ray) => ray.kind !== 'glass' && near(x, y, ray.x1, ray.y1));
    const dominant = (transmitted?.power ?? 0) > (reflected?.power ?? 0) ? transmitted : reflected;
    const tint = dominant ? rayTint(dominant.kind) : type === 'tir' ? cyan : gold;
    const magnitude = Math.sqrt(unit(power)) * strength;
    const flare = (1 - phase) ** 3;
    if (magnitude > 0) glow(ctx, x, y, 7 + flare * 12, tint, magnitude * (0.16 + flare * 0.36));
    if (reflected) drawBoundaryFan(ctx, x, y, reflected, phase, strength);
    if (transmitted) drawBoundaryFan(ctx, x, y, transmitted, phase, strength);
  }

  function drawPulse(ctx, pulse, strength, reduced) {
    const { x, y, trail } = pulse;
    if (!reduced && trail && trail.length > 1) {
      for (let index = 1; index < trail.length; index++) {
        const previous = trail[index - 1];
        const point = trail[index];
        const opacity = Math.min(unit(previous.a), unit(point.a)) * strength;
        stroke(ctx, previous.x, previous.y, point.x, point.y, color(cyan, opacity * 0.48), 8);
        stroke(ctx, previous.x, previous.y, point.x, point.y, color(white, opacity * 0.67), 2.3);
      }
    }

    glow(ctx, x, y, reduced ? 14 : 29, cyan, 0.81 * strength);
    glow(ctx, x, y, 8, white, 0.92 * strength);
    ctx.fillStyle = color(white, 0.99 * strength);
    ctx.beginPath();
    ctx.arc(x, y, reduced ? 2.8 : 3.9, 0, fullCircle);
    ctx.fill();
  }

  function drawArrival(ctx, hit, reduced) {
    const { x, y, age, power } = hit;
    const strength = Math.sqrt(unit(power));
    const flash = Math.exp(-age * 4.9) * strength;
    if (flash > 0.01) {
      glow(ctx, x, y, reduced ? 28 : 51, cyan, flash * 0.82);
      glow(ctx, x, y, 12, white, flash * 0.94);
    }

    if (reduced) return;
    for (let ring = 0; ring < 2; ring++) {
      const life = (age - ring * 0.1) / 0.85;
      if (life < 0 || life >= 1) continue;
      const radius = 8 + (1 - (1 - life) ** 2) * (ring === 0 ? 47 : 35);
      const opacity = (1 - life) ** 2 * strength * (ring === 0 ? 0.55 : 0.27);
      for (let quarter = 0; quarter < 4; quarter++) {
        const angle = Math.PI * (quarter * 0.5 + 0.09);
        arc(ctx, x, y, radius, angle, angle + 0.92, color(cyan, opacity), 1.25);
      }
    }
  }

  function drawCutover(ctx, ray) {
    if (ray.age > .82) return;
    const strength = Math.sqrt(unit(ray.power));
    const t = unit(ray.age / .31);
    const x = ray.x1 + (ray.x2 - ray.x1) * t;
    const y = ray.y1 + (ray.y2 - ray.y1) * t;
    const intensity = (1 - ray.age / .82) ** 2 * strength;
    const trail = ctx.createLinearGradient(ray.x1, ray.y1, ray.x2, ray.y2);
    trail.addColorStop(0, color(water, 0));
    trail.addColorStop(.57, color(water, intensity * .24));
    trail.addColorStop(1, color(white, intensity));
    stroke(ctx, ray.x1, ray.y1, x, y, trail, 5);
    glow(ctx, x, y, 27, water, intensity * .56);
    glow(ctx, ray.x1, ray.y1, 29, water, intensity * .65);
    const head = Math.atan2(ray.y2 - ray.y1, ray.x2 - ray.x1);
    for (let ring = 0; ring < 3; ring++) {
      const spread = unit((ray.age - ring * .068) / .48);
      if (spread <= 0 || spread === 1) continue;
      arc(ctx, ray.x1, ray.y1, 5 + 60 * spread, head - .94, head + .94,
        color(water, (1 - spread) * .65 * strength), 1.35);
    }
  }

  return function drawLightMotion(ctx, state) {
    const strength = unit(state.beamAlpha);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    if (state.active && !state.reduced && strength > 0.02) {
      const segments = measureRays(state.rays);
      drawFlow(ctx, segments, state.time, strength * (state.pulse ? 0.48 : 1));
      for (let index = 0; index < state.events.length; index++) {
        const contact = state.events[index];
        if (contact.type !== 'tir' && contact.type !== 'split') continue;
        const phase = cycle(state.time * 0.77 + index * 0.29);
        drawBoundary(ctx, contact, segments, phase, strength);
      }
    }

    if (state.pulse) drawPulse(ctx, state.pulse, strength, state.reduced);
    if (state.split && !state.reduced) drawCutover(ctx, state.split);
    if (state.hit) drawArrival(ctx, state.hit, state.reduced);
    ctx.restore();
  };
})();
