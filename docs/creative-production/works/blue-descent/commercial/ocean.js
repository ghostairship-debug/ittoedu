(() => {
  'use strict';

  const tau = Math.PI * 2;
  const unit = (value) => Math.max(0, Math.min(1, value));
  const ease = (value) => {
    const t = unit(value);
    return t * t * (3 - 2 * t);
  };
  const blend = (start, end, amount) => start + (end - start) * amount;
  const wrap = (value, span) => ((value % span) + span) % span;

  function randomSequence(seed) {
    return () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }

  function makeLayer(size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    return canvas;
  }

  function makeGrain() {
    const layer = makeLayer(128);
    const ctx = layer.getContext('2d');
    const pixels = ctx.createImageData(layer.width, layer.height);
    const random = randomSequence(2213);
    for (let index = 0; index < pixels.data.length; index += 4) {
      const tone = random() < 0.53 ? 0 : 218;
      pixels.data[index] = tone;
      pixels.data[index + 1] = tone;
      pixels.data[index + 2] = tone;
      pixels.data[index + 3] = random() * 13;
    }
    ctx.putImageData(pixels, 0, 0);
    return layer;
  }

  function makeFlake(seed, warm = false) {
    const layer = makeLayer(96);
    const ctx = layer.getContext('2d');
    const random = randomSequence(seed);
    const filaments = Array.from({ length: 58 }, () => {
      const angle = random() * tau;
      const distance = 28 * random() ** 0.68;
      return {
        x: 48 + Math.cos(angle) * distance * 1.22,
        y: 48 + Math.sin(angle) * distance * (0.61 + random() * 0.3),
        angle,
        radius: blend(0.4, 3, random() ** 1.8),
        opacity: blend(0.26, 0.76, random()),
      };
    });
    const lit = ctx.createRadialGradient(44, 43, 1, 48, 49, 32);
    lit.addColorStop(0, warm ? '#e7b66583' : '#a6cbd75e');
    lit.addColorStop(0.36, warm ? '#7b4e3290' : '#395a6280');
    lit.addColorStop(1, '#132f3b00');
    ctx.fillStyle = lit;
    ctx.ellipse(48, 48, 34, 23, -0.27, 0, tau);
    ctx.fill();
    for (const { x, y, angle, radius, opacity } of filaments) {
      ctx.beginPath();
      ctx.strokeStyle = warm ? '#cca86a' : '#90b8c3';
      ctx.globalAlpha = opacity * 0.59;
      ctx.lineWidth = 0.45 + random() * 0.9;
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + Math.cos(angle) * 5, y + Math.sin(angle) * 5, x + Math.cos(angle + 0.5) * 9, y + Math.sin(angle + 0.5) * 9, x + Math.cos(angle) * 13, y + Math.sin(angle) * 8);
      ctx.stroke();
      ctx.beginPath();
      ctx.globalAlpha = opacity;
      ctx.fillStyle = random() > 0.67 ? '#e4e1c4' : warm ? '#b58a5e' : '#789fae';
      ctx.ellipse(x, y, radius, radius * 0.57, angle, 0, tau);
      ctx.fill();
    }
    return layer;
  }

  function imageReady(image) {
    return image?.complete && image.naturalWidth > 0;
  }

  function coverCrop(image, w, h, scale = 1, anchorX = 0.55, anchorY = 0.39) {
    const factor = Math.max(w / image.naturalWidth, h / image.naturalHeight) * scale;
    const sw = w / factor;
    const sh = h / factor;
    return {
      x: (image.naturalWidth - sw) * anchorX,
      y: (image.naturalHeight - sh) * anchorY,
      sw,
      sh,
    };
  }

  function softGlow(ctx, x, y, radius, center, falloff = '#00000000', middle = null) {
    const glow = ctx.createRadialGradient(x, y, 0, x, y, radius);
    glow.addColorStop(0, center);
    if (middle) glow.addColorStop(0.34, middle);
    glow.addColorStop(1, falloff);
    ctx.fillStyle = glow;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function waterEdge(x, w, height, energy, phase) {
    return height + Math.sin(x / w * 5.2 + phase) * energy + Math.sin(x / w * 15.1 - phase * 1.4) * energy * 0.39 + Math.sin(x / w * 34.4 + phase * 2.1) * energy * 0.12;
  }

  function tracedFlake(t, choice) {
    const branch = ease((t - 0.44) / 0.56);
    const x = 0.42 + Math.sin(t * 4.7) * 0.047 + t * 0.085;
    const y = 0.28 + t * 0.55;
    if (choice === 'eat') return { x: x + branch * 0.22, y: y - branch * 0.22 };
    if (choice === 'break') return { x: x - branch * 0.12, y: y - branch * 0.12 };
    return { x, y };
  }

  function floorEdge(x) {
    return 0.17 + 0.055 * Math.sin(x * 9.5) + 0.024 * Math.sin(x * 29.8) + 0.011 * Math.cos(x * 77);
  }

  function makeSeafloor() {
    const layer = makeLayer(768);
    const ctx = layer.getContext('2d');
    const random = randomSequence(76238);
    const size = layer.width;
    const rock = ctx.createLinearGradient(0, size * 0.13, 0, size);
    rock.addColorStop(0, '#425354');
    rock.addColorStop(0.24, '#2b3f42');
    rock.addColorStop(0.68, '#14282d');
    rock.addColorStop(1, '#101c24');
    ctx.beginPath();
    ctx.moveTo(0, size);
    for (let index = 0; index <= 96; index++) {
      const nx = index / 96;
      ctx.lineTo(nx * size, floorEdge(nx) * size);
    }
    ctx.lineTo(size, size);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = rock;
    ctx.fillRect(0, 0, size, size);
    for (let index = 0; index < 3250; index++) {
      const nx = random();
      const ny = floorEdge(nx) + random() ** 1.45 * 0.85;
      const x = nx * size;
      const y = ny * size;
      const face = random() ** 2;
      const distance = 1 - unit((ny - 0.12) / 1.1);
      const radius = (2 + random() * 29) * (0.57 + distance * 0.55);
      ctx.fillStyle = face > 0.29 ? `rgba(123,151,137,${0.025 + face * 0.07 * distance})` : `rgba(3,12,18,${0.035 + distance * 0.13})`;
      ctx.beginPath();
      ctx.moveTo(x - radius * 0.65, y + radius * 0.18);
      ctx.lineTo(x - radius * 0.2, y - radius * 0.38);
      ctx.lineTo(x + radius * 0.45, y - radius * 0.25);
      ctx.lineTo(x + radius * 0.83, y + radius * 0.06);
      ctx.lineTo(x + radius * 0.19, y + radius * 0.23);
      ctx.closePath();
      ctx.fill();
    }
    const under = ctx.createLinearGradient(0, size * 0.21, 0, size);
    under.addColorStop(0, '#020c1200');
    under.addColorStop(0.55, '#020c125d');
    under.addColorStop(1, '#020c12fc');
    ctx.fillStyle = under;
    ctx.fillRect(0, 0, size, size);
    return layer;
  }

  const ventFlow = [
    [[0.23, 0.44], [0.26, 0.54], [0.29, 0.63], [0.34, 0.71], [0.39, 0.79]],
    [[0.39, 0.79], [0.45, 0.83], [0.49, 0.79], [0.53, 0.67], [0.56, 0.56]],
    [[0.56, 0.56], [0.573, 0.49], [0.579, 0.43], [0.586, 0.35], [0.58, 0.25]],
  ];

  function smoothPathPoint(path, t, w, h) {
    const index = Math.min(path.length - 2, Math.floor(t * (path.length - 1)));
    const fraction = (t * (path.length - 1)) % 1 || (t >= 1 ? 1 : 0);
    const [before, start, end, after] = [path[Math.max(0, index - 1)], path[index], path[index + 1], path[Math.min(path.length - 1, index + 2)]];
    const coord = (i) => {
      const delta = end[i] - start[i];
      const tangentStart = (end[i] - before[i]) * 0.5;
      const tangentEnd = (after[i] - start[i]) * 0.5;
      return start[i] + fraction * (tangentStart + fraction * (3 * delta - 2 * tangentStart - tangentEnd + fraction * (tangentStart + tangentEnd - 2 * delta)));
    };
    return { x: coord(0) * w, y: coord(1) * h };
  }

  function scenePresence(state, name) {
    const transition = state.transition;
    if (transition && Number.isFinite(transition.progress)) {
      const p = ease(transition.progress);
      if (transition.from === name && transition.to === name) return 1;
      if (transition.to === name) return p;
      if (transition.from === name) return 1 - p;
    }
    return state.active === name ? 1 : 0;
  }

  class DiveOcean {
    constructor(canvas, options = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.hero = options.heroImage;
      this.vent = options.ventImage;
      this.reduced = Boolean(options.reducedMotion);
      this.elapsed = 0;
      this.lastTime = undefined;
      this.lastDepth = 0;
      this.speed = 0;
      this.archiveOpenAt = null;
      this.ventStep = undefined;
      this.ventChangedAt = 0;
      this.particle = { x: 0, y: 0, visible: false };
      this.archive = { x: 0, y: 0, width: 0, height: 0, visible: false };
      if (!this.ctx) return;
      this.grain = this.ctx.createPattern(makeGrain(), 'repeat');
      this.flakes = [makeFlake(13), makeFlake(197), makeFlake(3701)];
      this.goldFlake = makeFlake(9537, true);
      const random = randomSequence(175262);
      this.drift = Array.from({ length: 174 }, () => ({
        x: random(), y: random(), z: random(),
        angle: random() * tau, size: random(), luma: random(),
      }));
    }

    syncCanvas() {
      const w = this.canvas.clientWidth;
      const h = this.canvas.clientHeight;
      if (w === 0 || h === 0) return false;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.75, 1560 / Math.max(w, h));
      const pixelsWide = Math.round(w * dpr);
      const pixelsHigh = Math.round(h * dpr);
      if (this.canvas.width !== pixelsWide || this.canvas.height !== pixelsHigh) {
        this.canvas.width = pixelsWide;
        this.canvas.height = pixelsHigh;
      }
      this.w = w;
      this.h = h;
      this.ctx.setTransform(pixelsWide / w, 0, 0, pixelsHigh / h, 0, 0);
      return true;
    }

    render(state) {
      if (!this.ctx || !this.syncCanvas()) return;
      const now = performance.now();
      const dt = Math.max(0, Math.min(42, now - (this.lastTime ?? now)));
      this.lastTime = now;
      if (!this.reduced && !state.paused) this.elapsed += dt * 0.001;
      const depth = Math.max(0, state.depth || 0);
      this.speed = this.reduced ? 0 : blend(this.speed, Math.min(Math.abs(depth - this.lastDepth) / 35, 1), 0.2);
      this.lastDepth = depth;
      this.particle.visible = false;
      this.archive.visible = false;
      this.drawWater(depth, state);
      this.drawSurface(depth);
      this.drawField(depth, state);
      if (state.active === 'snow') this.drawTrackedParticle(state);
      let archiveReveal = 0;
      if (state.archive === 'vent') {
        this.archiveOpenAt ??= now;
        archiveReveal = this.reduced ? 1 : ease((now - this.archiveOpenAt) / 760);
      } else {
        this.archiveOpenAt = null;
      }
      const ventPresence = scenePresence(state, 'vent');
      if (ventPresence > 0.002 && archiveReveal < 0.995 && (!state.archive || state.archive === 'vent')) {
        this.drawVentMechanism(state, now, ventPresence * (1 - archiveReveal));
      }
      if (state.archive === 'vent') this.drawArchive(archiveReveal);
    }

    drawWater(depth, state) {
      const { ctx, w, h } = this;
      const twilight = ease(depth / 890);
      const deep = ease((depth - 850) / 3100);
      const observing = state.active === 'fish';
      const angle = observing ? Math.max(-1, Math.min(1, state.diverAngle ?? 0)) : 0;
      const incident = observing ? unit(state.light ?? 1) : 1;
      const lit = (1 - twilight) * (0.26 + incident * 0.74);
      const hdr = ctx.createLinearGradient(w * 0.59, 0, w * 0.41, h);
      hdr.addColorStop(0, `rgb(${Math.round(7 + lit * 21)},${Math.round(19 + lit * 74)},${Math.round(28 + lit * 103)})`);
      hdr.addColorStop(0.39, `rgb(${Math.round(6 + lit * 5)},${Math.round(15 + lit * 30)},${Math.round(23 + lit * 48)})`);
      hdr.addColorStop(1, `rgb(3,${Math.round(9 - deep * 3)},${Math.round(15 - deep * 4)})`);
      ctx.fillStyle = hdr;
      ctx.fillRect(0, 0, w, h);

      const lightX = w * (0.56 - angle * 0.125);
      const lightY = h * (-0.11 + angle * 0.08);
      softGlow(ctx, lightX, lightY, Math.hypot(w, h) * 0.64, `rgba(103,185,206,${0.42 * lit})`, '#4f95ad00', `rgba(39,99,131,${0.18 * lit})`);
      const broadBeam = Math.exp(-depth / 140) * (0.22 + incident * 0.78);
      this.drawLightCones(lightX, lightY, broadBeam);
      if (observing) {
        softGlow(ctx, w * (0.5 - 0.11 * angle), h * (0.36 + 0.075 * angle), Math.max(w, h) * 0.56, `rgba(70,123,153,${0.04 + 0.22 * incident})`, '#375a7900');
      }
      const edges = ctx.createRadialGradient(w * 0.47, h * 0.38, Math.min(w, h) * 0.21, w * 0.47, h * 0.38, Math.max(w, h) * 0.78);
      edges.addColorStop(0, '#00071000');
      edges.addColorStop(0.58, '#00071017');
      edges.addColorStop(1, '#00050bb3');
      ctx.fillStyle = edges;
      ctx.fillRect(0, 0, w, h);
      if (this.grain) {
        ctx.globalAlpha = 0.38;
        ctx.fillStyle = this.grain;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;
      }
    }

    drawLightCones(cx, cy, strength) {
      if (strength < 0.025) return;
      const { ctx, w, h, elapsed } = this;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let ray = 0; ray < 11; ray++) {
        const heading = (ray - 4.5) * 0.122 + Math.sin(ray * 2.94 + elapsed * 0.24) * 0.035;
        const length = h * (0.62 + Math.cos(ray * 0.81) * 0.22);
        const width = w * (0.09 + Math.sin(ray * 1.41) * 0.036);
        ctx.save();
        ctx.translate(cx + (ray - 4) * w * 0.02, cy);
        ctx.rotate(heading);
        const falloff = ctx.createRadialGradient(0, 0, 0, 0, 0, length);
        const alpha = (0.02 + 0.039 * Math.sin(ray * 2.28) ** 2) * strength;
        falloff.addColorStop(0, `rgba(208,248,240,${alpha})`);
        falloff.addColorStop(0.38, `rgba(103,211,223,${alpha * 0.68})`);
        falloff.addColorStop(1, '#2c819a00');
        ctx.fillStyle = falloff;
        ctx.beginPath();
        ctx.moveTo(-3, 0);
        ctx.bezierCurveTo(-width * 0.32, length * 0.37, -width * 0.73, length * 0.71, -width * 0.93, length);
        ctx.lineTo(width * 0.7, length);
        ctx.bezierCurveTo(width * 0.51, length * 0.69, width * 0.32, length * 0.39, 3, 0);
        ctx.fill();
        ctx.restore();
      }
      ctx.restore();
    }

    drawSurface(depth) {
      if (!imageReady(this.hero) || depth >= 318) return;
      const { ctx, w, h, speed, elapsed } = this;
      const dip = ease(depth / 318);
      const edge = h * (1.15 - dip * 1.32);
      const energy = Math.min(31, h * 0.044) * (0.47 + speed * 0.53);
      const phase = elapsed * 0.82;
      const picture = coverCrop(this.hero, w, h, 1.025 + dip * 0.12, 0.57, 0.31);
      if (edge >= h + 50) {
        ctx.drawImage(this.hero, picture.x, picture.y, picture.sw, picture.sh, 0, 0, w, h);
        return;
      }
      this.surfaceLayer ??= makeLayer(2);
      this.surfaceMask ??= makeLayer(2);
      if (this.surfaceLayer.width !== w || this.surfaceLayer.height !== h) {
        this.surfaceLayer.width = w;
        this.surfaceLayer.height = h;
        this.surfaceMask.width = w;
        this.surfaceMask.height = h;
      }
      const layer = this.surfaceLayer.getContext('2d');
      layer.clearRect(0, 0, w, h);
      layer.drawImage(this.hero, picture.x, picture.y, picture.sw, picture.sh, 0, -dip * h * 0.12, w, h);
      if (!this.reduced && edge < h + 30 && edge > -36) {
        const band = Math.min(60, h * 0.13);
        for (let scan = Math.max(0, edge - band); scan < Math.min(h, edge + band); scan += 4) {
          const refraction = (1 - unit(Math.abs(scan - edge) / band)) ** 2;
          const offset = Math.sin(scan * 0.101 + phase * 2.71) * refraction * (6 + speed * 19);
          const sourceY = picture.y + (scan + dip * h * 0.12) * picture.sh / h;
          const shift = offset * picture.sw / w;
          const sourceX = Math.max(0, Math.min(this.hero.naturalWidth - picture.sw, picture.x - shift));
          const sourceHeight = Math.min(4.6 * picture.sh / h, this.hero.naturalHeight - sourceY);
          if (sourceHeight > 0) layer.drawImage(this.hero, sourceX, sourceY, picture.sw, sourceHeight, 0, scan, w, 4.7);
        }
      }
      const depthTint = layer.createLinearGradient(0, 0, 0, Math.max(1, edge));
      depthTint.addColorStop(0, '#04142200');
      depthTint.addColorStop(0.58, '#04142208');
      depthTint.addColorStop(1, `rgba(3,20,31,${0.06 + dip * 0.51})`);
      layer.fillStyle = depthTint;
      layer.fillRect(0, 0, w, h);
      const mask = this.surfaceMask.getContext('2d');
      mask.clearRect(0, 0, w, h);
      const softness = Math.min(93, h * 0.17);
      const column = Math.max(6, Math.floor(w / 70));
      for (let left = 0; left < w; left += column) {
        const ridge = waterEdge(left + column * 0.5, w, edge, energy, phase);
        const feather = mask.createLinearGradient(0, ridge - softness, 0, ridge + softness * 0.82);
        feather.addColorStop(0, '#ffffff');
        feather.addColorStop(0.43, '#ffffffd4');
        feather.addColorStop(0.67, '#ffffff4a');
        feather.addColorStop(1, '#ffffff00');
        mask.fillStyle = feather;
        mask.fillRect(left, 0, column, h);
      }
      layer.save();
      layer.globalCompositeOperation = 'destination-in';
      layer.drawImage(this.surfaceMask, 0, 0);
      layer.restore();
      ctx.drawImage(this.surfaceLayer, 0, 0, w, h);
      if (edge < h + 10 && edge > -16) this.drawWaterEdge(edge, energy, phase);
    }

    drawWaterEdge(edge, energy, phase) {
      const { ctx, w, h, speed } = this;
      ctx.save();
      const contact = ctx.createLinearGradient(0, 0, w, 0);
      contact.addColorStop(0, '#36788c05');
      contact.addColorStop(0.27, '#8cd3d54d');
      contact.addColorStop(0.59, '#d3f4ebbb');
      contact.addColorStop(1, '#79bad612');
      ctx.strokeStyle = contact;
      ctx.globalAlpha = (0.29 + speed * 0.39) * Math.sin(unit(edge / h) * Math.PI);
      ctx.lineWidth = Math.min(1.6, w * 0.003);
      ctx.shadowColor = '#6ccbe5';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      for (let segment = 0; segment <= 40; segment++) {
        const x = w * segment / 40;
        const y = waterEdge(x, w, edge, energy, phase);
        if (segment === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    drawField(depth, state) {
      const { ctx, w, h, elapsed, speed, drift, flakes } = this;
      const snow = scenePresence(state, 'snow');
      const dark = ease((depth - 1500) / 2500);
      const light = state.active === 'fish' ? unit(state.light ?? 1) : 1;
      const nearVent = scenePresence(state, 'vent');
      const count = w < 550 ? 115 : drift.length;
      const exposure = 0.3 + 0.7 * Math.exp(-depth / 410) + snow * 0.27;
      const spotlight = 0.11 + nearVent * 0.17 + snow * 0.43;
      softGlow(ctx, w * 0.43, h * 0.39, Math.max(w, h) * 0.52, `rgba(51,103,124,${spotlight * (0.56 + dark * 0.5)})`, '#0b3a5800');
      for (let index = 0; index < count; index++) {
        const { x, y, z, angle, size, luma } = drift[index];
        const perspective = 0.21 + z * z * 0.79;
        const pan = Math.sin(elapsed * (0.17 + 0.12 * z) + angle) * (0.011 + 0.043 * perspective);
        const offset = state.active === 'fish' ? (state.diverAngle ?? 0) * perspective * 0.08 : 0;
        const px = (wrap(x + pan - offset + 0.09, 1.18) - 0.09) * w;
        const py = (wrap(y + elapsed * (0.011 + perspective * 0.018) - depth * (0.00006 + perspective * 0.00015) + 0.08, 1.16) - 0.08) * h;
        const towardLens = Math.max(0, 1 - Math.hypot(px / w - 0.47, py / h - 0.38) * 1.31);
        const alpha = (0.25 + 0.75 * luma) * exposure * (0.53 + towardLens * 0.47) * (0.51 + light * 0.49);
        const diameter = blend(2.2, 13 + snow * 19, (size * 0.56 + perspective * 0.44) ** 2.3);
        ctx.globalAlpha = Math.min(0.88, alpha);
        if (diameter < 3.3) {
          ctx.fillStyle = index % 6 === 0 ? '#e1d9a9' : '#a2c3d4';
          ctx.fillRect(px, py, diameter * 0.36, diameter * 0.35 + speed * perspective * 3.5);
        } else {
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(angle + elapsed * (0.08 - perspective * 0.13));
          ctx.drawImage(flakes[index % flakes.length], -diameter / 2, -diameter / 2, diameter, diameter * (1 + speed * 0.28));
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
    }

    drawTrackedParticle(state) {
      const { ctx, w, h, elapsed, goldFlake } = this;
      const tracked = Boolean(state.particleTracked);
      const fraction = tracked ? unit(state.particleProgress ?? 0) : 0;
      const choice = state.particleChoice ?? 'sink';
      const point = tracedFlake(fraction, choice);
      const driftX = Math.sin(elapsed * 0.9) * (tracked ? 2.5 : 6.5);
      const driftY = Math.cos(elapsed * 0.72) * (tracked ? 2 : 4.5);
      const x = point.x * w + driftX;
      const y = point.y * h + driftY;
      this.particle = { x, y, visible: true };
      const radius = Math.min(64, Math.max(31, w * 0.085));
      const consumed = choice === 'eat' ? ease((fraction - 0.72) / 0.28) : 0;
      const split = choice === 'break' ? ease((fraction - 0.68) / 0.32) : 0;
      const sinking = choice === 'sink' ? ease((fraction - 0.76) / 0.24) : 0;

      if (fraction > 0.025) {
        this.drawParticleTrace(fraction, choice, driftX, driftY);
      }
      const remaining = 1 - Math.max(consumed * 0.86, split * 0.83, sinking * 0.69);
      softGlow(ctx, x, y, radius * 1.75, `rgba(193,123,48,${0.23 * remaining})`, '#d6882700', `rgba(222,143,61,${0.09 * remaining})`);
      const diameter = radius * (1.09 - consumed * 0.31 - sinking * 0.17);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(fraction * 3.1 + Math.sin(elapsed * 0.78) * 0.19);
      ctx.globalAlpha = remaining;
      ctx.drawImage(goldFlake, -diameter / 2, -diameter / 2, diameter, diameter);
      ctx.restore();
      if (split > 0.01) {
        for (let fragment = 0; fragment < 9; fragment++) {
          const angle = fragment * 2.399;
          const fan = split * radius * (0.36 + 0.11 * fragment);
          const r = radius * (0.12 + (fragment % 3) * 0.072);
          ctx.globalAlpha = Math.min(1, split * 1.6) * (0.86 - fragment * 0.047);
          ctx.drawImage(goldFlake, x + Math.cos(angle) * fan - r / 2, y + Math.sin(angle) * fan - r / 2, r, r);
        }
        ctx.globalAlpha = 1;
      }
      if (consumed > 0.01) {
        softGlow(ctx, x, y, radius * 1.3, `rgba(89,172,160,${Math.sin(consumed * Math.PI) * 0.25})`, '#45af9e00');
      }
    }

    drawParticleTrace(fraction, choice, dx, dy) {
      const { ctx, w, h } = this;
      ctx.save();
      const trace = ctx.createLinearGradient(0, h * 0.25, 0, h * (0.38 + fraction * 0.53));
      trace.addColorStop(0, '#d5c28f29');
      trace.addColorStop(0.45, '#c79c5d72');
      trace.addColorStop(1, '#f5d48dc7');
      ctx.strokeStyle = trace;
      ctx.lineWidth = 1.1;
      ctx.shadowColor = '#d7a666';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      for (let index = 0; index <= 36; index++) {
        const point = tracedFlake(fraction * index / 36, choice);
        const x = point.x * w + dx;
        const y = point.y * h + dy;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    drawVentMechanism(state, now, opacity) {
      const { ctx, w, h, elapsed } = this;
      const step = [0, 1, 2].includes(state.ventStep) ? state.ventStep : 0;
      if (this.ventStep !== step) {
        this.ventStep = step;
        this.ventChangedAt = now;
      }
      const stepProgress = this.reduced ? 1 : ease((now - this.ventChangedAt) / 590);
      this.seafloor ??= makeSeafloor();
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.drawImage(this.seafloor, 0, h * 0.32, w, h * 0.68);
      softGlow(ctx, w * 0.49, h * 0.79, Math.min(w, h) * 0.39, `rgba(150,72,36,${step === 0 ? 0.1 : 0.28 + stepProgress * 0.13})`, '#863a1c00');
      softGlow(ctx, w * 0.26, h * 0.42, Math.min(w, h) * 0.37, `rgba(55,132,141,${step === 0 ? 0.18 : 0.09})`, '#2a646700');

      for (let index = 0; index < ventFlow.length; index++) {
        const path = ventFlow[index];
        const active = index === step;
        const shown = index <= step;
        const phase = active ? Math.max(0.16, stepProgress) : 1;
        const color = ['#82d8db', '#f3b77c', '#c4d2bf'][index];
        ctx.beginPath();
        for (let sample = 0; sample <= 36; sample++) {
          const point = smoothPathPoint(path, sample / 36 * phase, w, h);
          if (sample === 0) ctx.moveTo(point.x, point.y);
          else ctx.lineTo(point.x, point.y);
        }
        ctx.lineCap = 'round';
        ctx.lineWidth = active ? 2.2 : 1.2;
        ctx.strokeStyle = color;
        ctx.globalAlpha = opacity * (active ? 0.61 : shown ? 0.27 : 0.08);
        ctx.shadowColor = color;
        ctx.shadowBlur = active ? 10 : 3;
        ctx.stroke();
        ctx.shadowBlur = 0;
        if (!shown) continue;
        for (let index = 0; index < 18; index++) {
          const progress = this.reduced ? (index + 0.7) / 18 : ((index + 0.7) / 18 + elapsed * (active ? 0.34 : 0.21)) % 1;
          if (progress > phase) continue;
          const point = smoothPathPoint(path, progress, w, h);
          const radius = 0.6 + (index % 5) * 0.23;
          ctx.globalAlpha = opacity * (active ? 0.85 : 0.33) * (0.51 + 0.45 * Math.sin(progress * Math.PI));
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(point.x, point.y, radius, 0, tau);
          ctx.fill();
        }
      }
      if (step === 2) this.drawPlume(stepProgress, opacity);
      ctx.restore();
    }

    drawPlume(progress, opacity) {
      const { ctx, w, h, elapsed } = this;
      const random = randomSequence(3290);
      for (let index = 0; index < 72; index++) {
        const rise = wrap(random() + elapsed * (0.087 + random() * 0.045), 1);
        const current = random() - 0.5;
        const density = random();
        if (rise > progress) continue;
        const y = (0.5 - 0.31 * rise) * h;
        const x = (0.578 + rise * 0.023 + current * (0.019 + 0.11 * rise)) * w;
        const size = (1 - rise * 0.4) * (4 + density * 19);
        ctx.globalAlpha = opacity * (1 - rise) * (0.17 + 0.5 * density);
        ctx.drawImage(this.flakes[index % this.flakes.length], x - size * 0.5, y - size * 0.5, size, size);
      }
    }

    drawArchive(reveal) {
      if (!imageReady(this.vent)) return;
      const { ctx, w, h } = this;
      const shot = this.vent;
      const scale = Math.min(w * 0.91 / shot.naturalWidth, h * 0.76 / shot.naturalHeight);
      const width = shot.naturalWidth * scale;
      const height = shot.naturalHeight * scale;
      const x = (w - width) * 0.5;
      const y = (h - height) * 0.45;
      this.archive = { x, y, width, height, reveal, visible: true };

      if (reveal >= 0.998) {
        ctx.drawImage(shot, x, y, width, height);
        return;
      }
      const focusX = x + width * 0.585;
      const focusY = y + height * 0.36;
      const rx = Math.max(0.8, width * blend(0.015, 0.91, reveal));
      const ry = Math.max(0.8, height * blend(0.16, 1.07, reveal));
      const roll = -0.12 * (1 - reveal);
      this.archiveMask ??= makeLayer(2);
      const mask = this.archiveMask;
      const pw = Math.ceil(width);
      const ph = Math.ceil(height);
      if (mask.width !== pw || mask.height !== ph) {
        mask.width = pw;
        mask.height = ph;
      }
      const layer = mask.getContext('2d');
      layer.clearRect(0, 0, pw, ph);
      layer.drawImage(shot, 0, 0, pw, ph);
      layer.save();
      layer.globalCompositeOperation = 'destination-in';
      layer.translate(focusX - x, focusY - y);
      layer.rotate(roll);
      layer.scale(rx, ry);
      const feather = layer.createRadialGradient(0, 0, 0, 0, 0, 1);
      feather.addColorStop(0, '#fff');
      feather.addColorStop(0.61 + 0.36 * reveal, '#fff');
      feather.addColorStop(1, '#ffffff00');
      layer.fillStyle = feather;
      layer.fillRect(-4 / Math.max(0.001, rx / pw), -4 / Math.max(0.001, ry / ph), 8 / Math.max(0.001, rx / pw), 8 / Math.max(0.001, ry / ph));
      layer.restore();
      softGlow(ctx, focusX, focusY, Math.max(width * 0.24, 30), `rgba(91,155,173,${Math.sin(reveal * Math.PI) * 0.34})`, '#04394a00');
      ctx.drawImage(mask, x, y, width, height);
    }

    destroy() {
      this.archiveMask = null;
      this.surfaceLayer = null;
      this.surfaceMask = null;
      this.seafloor = null;
      this.ctx = null;
      this.particle.visible = false;
      this.archive.visible = false;
    }
  }

  window.DiveOcean = DiveOcean;
})();
