var drawStudioLight = (() => {
  const cobalt = '54,66,192';
  const ochre = '161,80,53';
  const violet = '105,70,159';
  const paper = '255,250,232';
  const graphite = '73,70,91';
  const tau = Math.PI * 2;
  const color = (rgb, opacity) => `rgba(${rgb},${opacity})`;
  const unit = value => Math.min(1, Math.max(0, value));
  const density = power => Math.sqrt(unit(power ?? 1));

  function stroke(ctx, ax, ay, bx, by, paint, width) {
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineWidth = width;
    ctx.strokeStyle = paint;
    ctx.stroke();
  }

  function arc(ctx, x, y, radius, from, to, paint, width) {
    ctx.beginPath();
    ctx.arc(x, y, radius, from, to);
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function drawArchive(ctx, archive) {
    ctx.setLineDash([3, 6]);
    for (const ray of archive) {
      if (ray.power < .035) continue;
      stroke(ctx, ray.x1, ray.y1, ray.x2, ray.y2, color(graphite, .48 * density(ray.power)), 1.4);
    }
    ctx.setLineDash([]);
  }

  function drawRay(ctx, ray) {
    const ink = density(ray.power);
    if (ink < .055) return;
    const leak = ray.kind === 'escape' || ray.kind === 'water' || ray.kind === 'liquid';
    const tint = leak ? ochre : cobalt;
    const { x1, y1, x2, y2 } = ray;
    if (leak) {
      const scatter = ctx.createLinearGradient(x1, y1, x2, y2);
      scatter.addColorStop(0, color(tint, .24 * ink));
      scatter.addColorStop(.5, color(tint, .15 * ink));
      scatter.addColorStop(1, color(tint, .035 * ink));
      stroke(ctx, x1, y1, x2, y2, scatter, 7.5 * ink + 2.4);
    }
    const trail = ctx.createLinearGradient(x1, y1, x2, y2);
    trail.addColorStop(0, color(tint, .96 * ink));
    trail.addColorStop(1, color(tint, (leak ? .43 : .86) * ink));
    stroke(ctx, x1, y1, x2, y2, trail, 1.15 + 1.8 * ink);
  }

  function drawPulse(ctx, pulse, reduced) {
    const { x, y, trail = [], power } = pulse;
    const ink = density(power);
    const tint = pulse.kind === 'water' || pulse.kind === 'escape' ? ochre : pulse.hue === 'violet' ? violet : cobalt;
    if (!reduced) {
      for (let index = 1; index < trail.length; index++) {
        const rear = trail[index - 1];
        const tip = trail[index];
        const amount = unit(tip.a ?? 1);
        const weight = density(tip.power ?? power) * amount ** 1.6;
        if (weight < .018) continue;
        stroke(ctx, rear.x, rear.y, tip.x, tip.y, color(tint, .83 * weight), 1.1 + 5.1 * weight);
        stroke(ctx, rear.x, rear.y, tip.x, tip.y, color(paper, weight), .65 + 1.65 * weight);
      }
    }
    const heading = pulse.heading ?? 0;
    ctx.beginPath();
    ctx.ellipse(x, y, (reduced ? 3.8 : 7.4) * (.7 + .3 * ink), 3.1, heading, 0, tau);
    ctx.fillStyle = color(paper, .88);
    ctx.fill();
    ctx.lineWidth = 1.45;
    ctx.strokeStyle = color(tint, .98);
    ctx.stroke();
  }

  function drawContact(ctx, contact, reduced) {
    const { x, y, age = 0, kind, heading = 0 } = contact;
    if (age < 0 || age >= .54) return;
    const leak = contact.wet || kind === 'water' || kind === 'escape' || kind === 'blocked';
    const tint = leak ? ochre : cobalt;
    const ink = density(contact.power);
    const press = Math.max(0, 1 - age / .42);
    arc(ctx, x, y, 3.2 + 1.6 * press, 0, tau, color(tint, ink * press), 1.45);
    if (reduced) return;
    const center = kind === 'blocked' ? heading + Math.PI : heading;
    for (let index = 0; index < 2; index++) {
      const progress = (age - index * .052) / .40;
      if (progress < 0 || progress >= 1) continue;
      const spread = .66 + .65 * progress;
      const radius = 6 + (23 - 5 * index) * (1 - (1 - progress) ** 2);
      arc(ctx, x, y, radius, center - spread, center + spread, color(tint, .69 * ink * (1 - progress)), 1.3);
    }
  }

  function drawArrival(ctx, hit, reduced) {
    const { x, y, age = 0, heading = 0 } = hit;
    if (age < 0 || age > .95) return;
    const ink = density(hit.power);
    const tint = hit.hue === 'amber' ? ochre : hit.hue === 'violet' || hit.sensor === 'b' ? violet : cobalt;
    const pressure = 1 - age / .98;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(heading);
    ctx.beginPath();
    ctx.ellipse(0, 0, 4.3, 7.7, 0, 0, tau);
    ctx.fillStyle = color(tint, .89 * ink * pressure);
    ctx.fill();
    if (!reduced) {
      ctx.scale(.66, 1);
      for (let index = 0; index < 2; index++) {
        const progress = (age - index * .075) / .68;
        if (progress < 0 || progress >= 1) continue;
        const radius = 9 + (34 - 5 * index) * (1 - (1 - progress) ** 2);
        arc(ctx, 0, 0, radius, -1.38, 1.38, color(tint, .74 * ink * (1 - progress)), 1.5);
      }
    }
    ctx.restore();
  }

  return function drawStudioLight(ctx, { rays = [], pulses = [], hits = [], contacts = [], reduced = false, archive = [] }) {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    drawArchive(ctx, archive);
    for (const ray of rays) drawRay(ctx, ray);
    for (const contact of contacts) drawContact(ctx, contact, reduced);
    for (const pulse of pulses) drawPulse(ctx, pulse, reduced);
    for (const hit of hits) drawArrival(ctx, hit, reduced);
    ctx.restore();
  };
})();
