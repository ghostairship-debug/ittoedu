// The same persistent Canvas painter runs in the GLX Source and in the direct HTML comparison.
// All positions are in 1600 × 900 author coordinates. The motion clock and experiments are local.
export function mountStage(canvas, { reducedMotion, onDraw, initialScene = 1 } = {}) {
  const document = canvas.ownerDocument;
  const view = document.defaultView;
  const context = canvas.getContext('2d', { alpha: false });
  const width = 1600;
  const height = 900;
  const area = { x: 760, y: 126, width: 750, height: 609 };
  const motion = view.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedMotion ?? motion.matches;
  const clamp = (value, lower = 0, upper = 1) => Math.max(lower, Math.min(upper, value));
  const lerp = (from, to, fraction) => from + (to - from) * fraction;
  const wrap = (value, extent) => ((value % extent) + extent) % extent;
  const extent = [0, 15, 80, 190, 405, 520, 770, 990, 1100, 1650, 2120, 2510, 2790, 2940, 3010, 3080, 3210, 3330, 440, 40];
  const quietScenes = new Set([12, 14, 16, 18, 20]);
  const waterPalettes = [
    ['#101f2d', '#164353', '#062031', '#071825', '#183d49'],
    ['#091c2b', '#0d3c50', '#082435', '#061827', '#154759'],
    ['#071625', '#103347', '#102c3d', '#06121f', '#234655'],
    ['#071520', '#173244', '#122b3a', '#071521', '#254655'],
  ];
  const areaX = x => area.x + area.width * x;
  const areaY = y => area.y + area.height * y;
  const seeded = seed => () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const random = seeded(31072026);
  const droplets = Array.from({ length: 112 }, (_, index) => ({
    x: random(), y: random(), layer: index % 3, speed: random(), phase: random() * Math.PI * 2,
  }));
  const flakes = Array.from({ length: 58 }, (_, id) => ({
    id: id + 1, x: random(), phase: random(), speed: .05 + random() * .065,
    motion: random() * 6.28, radius: 1.1 + random() * 2.5,
  }));
  const plumes = Array.from({ length: 86 }, () => ({
    progress: random(), drift: random() * 2 - 1, speed: .10 + random() * .16,
    offset: random() * Math.PI * 2, size: .6 + random() * 1.4,
  }));
  const texture = waterTexture();
  const environment = waterPalettes.map(palette => waterPlate(palette));
  const terrain = terrainPlate();
  const shaft = beamSprite();
  const sediment = fogSprite('#d0c7af');
  const warmSmoke = fogSprite('#6a9ba6');
  const eyeGlow = fogSprite('#85d8d9');
  const specimen = new view.Path2D('M-174 0 C-137 -8 -101 -34 -53 -51 C2 -70 69 -69 117 -43 C152 -25 164 -8 165 2 C154 8 140 12 127 17 C103 41 56 53 9 52 C-64 51 -115 27 -153 10 Z');
  const light = { x: .56, y: .43, red: .8, belly: .43 };
  const snow = { time: 0, paused: false, selectedId: null };
  let scene = initialScene;
  let depth = extent[scene - 1];
  let worldTime = 0;
  let camera = 0;
  let fateMix = 0;
  let frame = 0;
  let lastTime;
  let drawCount = 0;
  let revision = 0;
  let visual;
  let active = true;
  let disposed = false;

  function makeCanvas(w, h) {
    const result = document.createElement('canvas');
    result.width = w;
    result.height = h;
    return result;
  }

  function fogSprite(color) {
    const image = makeCanvas(64, 64);
    const drawing = image.getContext('2d');
    const fog = drawing.createRadialGradient(32, 32, 0, 32, 32, 32);
    fog.addColorStop(0, color);
    fog.addColorStop(.27, `${color}ba`);
    fog.addColorStop(.66, `${color}39`);
    fog.addColorStop(1, `${color}00`);
    drawing.fillStyle = fog;
    drawing.fillRect(0, 0, 64, 64);
    return image;
  }

  function beamSprite() {
    const image = makeCanvas(144, 288);
    const drawing = image.getContext('2d');
    const cross = drawing.createLinearGradient(0, 0, 144, 0);
    cross.addColorStop(0, '#a1ddd600');
    cross.addColorStop(.27, '#a1ddd640');
    cross.addColorStop(.49, '#c5ebe7ef');
    cross.addColorStop(.74, '#a1ddd638');
    cross.addColorStop(1, '#a1ddd600');
    drawing.fillStyle = cross;
    drawing.fillRect(0, 0, 144, 288);
    drawing.globalCompositeOperation = 'destination-in';
    const falloff = drawing.createLinearGradient(0, 0, 0, 288);
    falloff.addColorStop(0, '#00000000');
    falloff.addColorStop(.08, '#000');
    falloff.addColorStop(.29, '#000000ab');
    falloff.addColorStop(.69, '#00000028');
    falloff.addColorStop(1, '#00000000');
    drawing.fillStyle = falloff;
    drawing.fillRect(0, 0, 144, 288);
    return image;
  }

  function waterTexture() {
    const columns = 267;
    const rows = 150;
    const image = makeCanvas(columns, rows);
    const drawing = image.getContext('2d');
    const pixels = drawing.createImageData(columns, rows);
    const grain = seeded(553);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const at = (y * columns + x) * 4;
        const light = grain() > .47;
        pixels.data[at] = light ? 164 : 1;
        pixels.data[at + 1] = light ? 206 : 12;
        pixels.data[at + 2] = light ? 208 : 25;
        pixels.data[at + 3] = grain() * (7 + x / columns * 6);
      }
    }
    drawing.putImageData(pixels, 0, 0);
    return image;
  }

  function waterPlate(colors) {
    const image = makeCanvas(800, 450);
    const drawing = image.getContext('2d');
    const gradient = drawing.createLinearGradient(70, 0, 412, 450);
    gradient.addColorStop(0, colors[0]);
    gradient.addColorStop(.26, colors[1]);
    gradient.addColorStop(.57, colors[2]);
    gradient.addColorStop(1, colors[3]);
    drawing.fillStyle = gradient;
    drawing.fillRect(0, 0, 800, 450);
    const haze = drawing.createRadialGradient(624, 168, 0, 585, 183, 420);
    haze.addColorStop(0, `${colors[4]}d0`);
    haze.addColorStop(.58, `${colors[4]}46`);
    haze.addColorStop(1, `${colors[4]}00`);
    drawing.fillStyle = haze;
    drawing.fillRect(0, 0, 800, 450);
    drawing.drawImage(texture, 0, 0, 800, 450);
    const leftShade = drawing.createLinearGradient(0, 0, 780, 0);
    leftShade.addColorStop(0, '#030b16ae');
    leftShade.addColorStop(.43, '#030b1662');
    leftShade.addColorStop(.68, '#030b161b');
    leftShade.addColorStop(1, '#030b1600');
    drawing.fillStyle = leftShade;
    drawing.fillRect(0, 0, 800, 450);
    return image;
  }

  function terrainPlate() {
    const image = makeCanvas(800, 280);
    const drawing = image.getContext('2d');
    const hillRandom = seeded(88331);
    for (let layer = 0; layer < 4; layer++) {
      const edge = [];
      for (let point = 0; point <= 40; point++) {
        const x = point * 20;
        const y = 42 + layer * 34 + Math.sin(point * .43 + layer) * (16 + layer * 3)
          + Math.sin(point * .17 + layer) * 19 + hillRandom() * (layer * 6 + 8);
        edge.push([x, y]);
      }
      drawing.beginPath();
      edge.forEach(([x, y], index) => index ? drawing.lineTo(x, y) : drawing.moveTo(x, y));
      drawing.lineTo(800, 280);
      drawing.lineTo(0, 280);
      drawing.closePath();
      const stone = drawing.createLinearGradient(0, 25 + layer * 30, 20, 220);
      stone.addColorStop(0, ['#244654', '#233744', '#18313d', '#161f26'][layer]);
      stone.addColorStop(1, '#080f1a');
      drawing.fillStyle = stone;
      drawing.fill();
      drawing.save();
      drawing.clip();
      for (let crack = 0; crack < 220; crack++) {
        const x = hillRandom() * 800;
        const y = 28 + layer * 38 + hillRandom() * 180;
        const length = 4 + hillRandom() * 36;
        drawing.strokeStyle = crack % 3 === 0 ? '#92948b18' : '#060d165e';
        drawing.beginPath();
        drawing.moveTo(x, y);
        drawing.lineTo(x + length * .37, y - length * .24);
        drawing.lineTo(x + length, y - length * .1);
        drawing.stroke();
      }
      drawing.restore();
    }
    drawing.globalCompositeOperation = 'destination-in';
    const edgeFade = drawing.createLinearGradient(0, 0, 200, 0);
    edgeFade.addColorStop(0, '#00000000');
    edgeFade.addColorStop(1, '#000');
    drawing.fillStyle = edgeFade;
    drawing.fillRect(0, 0, 800, 280);
    return image;
  }

  function paintBeam(x, y, destinationX, destinationY, span, opacity) {
    const dx = destinationX - x;
    const dy = destinationY - y;
    const length = Math.hypot(dx, dy);
    context.save();
    context.globalAlpha = opacity;
    context.translate(x, y);
    context.rotate(Math.atan2(-dx, dy));
    context.drawImage(shaft, -span / 2, 0, span, length);
    context.restore();
  }

  function paintWater(sun) {
    const band = clamp(depth / 1080, 0, 3);
    const from = Math.floor(band);
    const blend = band - from;
    context.drawImage(environment[from], 0, 0, width, height);
    if (blend > .004 && environment[from + 1]) {
      context.globalAlpha = blend;
      context.drawImage(environment[from + 1], 0, 0, width, height);
      context.globalAlpha = 1;
    }
    if (sun < .025) return;
    const time = worldTime;
    const rayY = -86 + camera * 42;
    context.save();
    context.globalCompositeOperation = 'screen';
    for (let ray = 0; ray < 8; ray++) {
      const source = 898 + ray * 72 + Math.sin(time * .28 + ray) * (13 + ray % 3 * 9);
      const foot = source - 420 + Math.sin(time * .19 + ray * .73) * 69;
      const broad = 45 + (ray % 4) * 33;
      paintBeam(source, rayY, foot, 835, broad, sun * (.115 + ray % 3 * .045));
      if (ray % 3 === 0) paintBeam(source + 20, rayY, foot - 54, 840, broad * 1.55, sun * .045);
    }
    for (let layer = 0; layer < 7; layer++) {
      context.strokeStyle = `rgba(166,223,213,${sun * (.04 + layer * .006)})`;
      context.lineWidth = 1.1 + (layer % 2) * 1.25;
      context.beginPath();
      const shore = 12 + layer * 13 + camera * 50;
      for (let x = 660; x <= 1650; x += 14) {
        const y = shore + Math.sin(x * .012 + time * .45 + layer * .85) * (5 + layer * .8)
          + Math.sin(x * .024 - time * .35) * 5;
        if (x === 660) context.moveTo(x, y);
        else context.lineTo(x, y);
      }
      context.stroke();
    }
    context.restore();
  }

  function paintSuspension(quiet) {
    const turn = worldTime;
    for (let layer = 0; layer < 3; layer++) {
      const opacity = [quiet ? .05 : .12, quiet ? .08 : .22, quiet ? .1 : .31][layer];
      context.fillStyle = `rgba(177,212,216,${opacity})`;
      context.beginPath();
      for (const particle of droplets) {
        if (particle.layer !== layer) continue;
        const x = wrap(particle.x * width + Math.sin(turn * .17 + particle.phase) * (14 + layer * 18) + camera * layer * 14, width);
        const y = wrap(particle.y * height + turn * (1 + particle.speed * 6) * (layer + .3) - camera * (18 + layer * 19), height);
        if (x < 600 && particle.speed < .79) continue;
        const radius = .55 + layer * .73 + particle.speed * .64;
        context.moveTo(x + radius, y);
        context.ellipse(x, y, radius, radius * .66, .36, 0, Math.PI * 2);
      }
      context.fill();
    }
  }

  function paintLanternfish(counterlight) {
    const centerX = 1133;
    const centerY = 415;
    const aimX = areaX(light.x);
    const aimY = areaY(light.y);
    const aim = clamp(1 - Math.hypot(aimX - centerX, aimY - centerY) / 495);
    const reflected = counterlight ? 0 : light.red * aim;
    if (!counterlight) {
      const sourceX = 1484;
      const sourceY = 158;
      const angle = Math.atan2(aimY - sourceY, aimX - sourceX);
      const coneX = aimX + Math.cos(angle) * 205;
      const coneY = aimY + Math.sin(angle) * 205;
      paintBeam(sourceX, sourceY, coneX, coneY, 138, .18 + light.red * .19);
      paintBeam(sourceX, sourceY, coneX, coneY, 244, .075);
      context.globalAlpha = .22 + light.red * .19;
      context.drawImage(sediment, aimX - 188, aimY - 170, 376, 340);
      context.globalAlpha = 1;
    } else {
      const halo = context.createRadialGradient(centerX - 3, centerY - 75, 18, centerX - 3, centerY - 26, 354);
      halo.addColorStop(0, '#538e9bb8');
      halo.addColorStop(.55, '#4a889557');
      halo.addColorStop(1, '#4a889500');
      context.fillStyle = halo;
      context.fillRect(730, 94, 802, 661);
    }
    context.save();
    context.translate(centerX, centerY + (reduced || !active ? 0 : Math.sin(worldTime * 1.5) * 12));
    context.rotate(counterlight ? .17 : -.10);
    const modelContrast = Math.abs(light.belly - .52);
    const red = Math.round(32 + reflected * 149);
    const green = Math.round(47 + aim * 26 - reflected * 14);
    const blue = Math.round(53 + aim * 25 - reflected * 14);
    context.fillStyle = counterlight ? '#172b36bf' : `rgba(${Math.round(red * .68)},${green},${blue},.86)`;
    context.strokeStyle = counterlight ? '#57909c42' : '#b4d1c94d';
    context.lineWidth = 1.8;
    context.beginPath();
    context.moveTo(-80, -31);
    context.quadraticCurveTo(-110, -53, -87, -79);
    context.quadraticCurveTo(-61, -59, -19, -56);
    context.lineTo(65, -29);
    context.quadraticCurveTo(91, -5, 105, 35);
    context.quadraticCurveTo(-1, 17, -72, 39);
    context.lineTo(-165, 13);
    const tail = Math.sin(worldTime * 2.1) * (counterlight ? 4 : 8);
    context.quadraticCurveTo(-185, 38 + tail, -224, 40 + tail);
    context.lineTo(-205, 4 + tail);
    context.quadraticCurveTo(-223, -15 + tail, -223, -39 + tail);
    context.quadraticCurveTo(-185, -32 + tail, -158, -12);
    context.closePath();
    context.fill();
    context.stroke();

    if (counterlight) {
      const shaded = context.createLinearGradient(0, -57, 0, 50);
      shaded.addColorStop(0, '#071724ef');
      shaded.addColorStop(.56, '#142c3de0');
      const bellyLight = Math.round(39 + light.belly * 113);
      shaded.addColorStop(1, `rgba(${Math.round(bellyLight * .77)},${bellyLight + 21},${bellyLight + 27},${.66 + modelContrast * .30})`);
      context.fillStyle = shaded;
    } else {
      const shaded = context.createLinearGradient(-20, -64, 8, 52);
      shaded.addColorStop(0, '#102733');
      shaded.addColorStop(.19, `rgb(${red},${green},${blue})`);
      shaded.addColorStop(.61, `rgb(${Math.round(red * .8)},${green - 13},${blue - 12})`);
      shaded.addColorStop(1, '#14151e');
      context.fillStyle = shaded;
    }
    context.fill(specimen);
    context.save();
    context.clip(specimen);
    if (!counterlight) {
      for (let row = 0; row < 7; row++) {
        context.strokeStyle = row % 2 === 0 ? `rgba(236,197,163,${.042 + reflected * .13})` : '#18334461';
        context.lineWidth = 1.2;
        context.beginPath();
        for (let scale = 0; scale < 13; scale++) {
          const x = -141 + scale * 20 + (row % 2) * 10;
          const y = -41 + row * 13.5;
          context.moveTo(x, y - 5);
          context.quadraticCurveTo(x + 15, y, x, y + 6);
        }
        context.stroke();
      }
    }
    context.restore();
    context.strokeStyle = counterlight ? '#243e4a93' : `rgba(170,206,204,${.20 + aim * .12})`;
    context.lineWidth = 1.7;
    context.stroke(specimen);

    if (counterlight) {
      for (let index = 0; index < 15; index++) {
        const x = -107 + index * 14;
        const y = 31 + Math.sin(index * .225) * 14 - index * .17;
        const glow = 12 + light.belly * 16;
        context.globalAlpha = .13 + light.belly * .45;
        context.drawImage(eyeGlow, x - glow, y - glow, glow * 2, glow * 2);
        context.fillStyle = '#b4f1e8';
        context.beginPath();
        context.ellipse(x, y, 1.7, 1.15, .15, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    } else {
      const pupil = context.createRadialGradient(112, -27, 1, 112, -24, 18);
      pupil.addColorStop(0, '#c9e1c8');
      pupil.addColorStop(.18, '#517c79');
      pupil.addColorStop(.43, '#0a1b24');
      pupil.addColorStop(.66, '#27454d');
      pupil.addColorStop(1, '#0a202d00');
      context.fillStyle = pupil;
      context.fillRect(90, -45, 43, 42);
      context.strokeStyle = '#6a98975c';
      context.beginPath();
      context.moveTo(86, -30);
      context.quadraticCurveTo(73, -9, 78, 10);
      context.quadraticCurveTo(83, 25, 68, 31);
      context.moveTo(155, 2);
      context.quadraticCurveTo(132, 8, 119, 2);
      context.stroke();
    }
    context.restore();
    return reflected;
  }

  function paintPlankton() {
    const shapes = scene === 7 ? 5 : 4;
    for (let index = 0; index < shapes; index++) {
      const radius = (scene === 7 ? 21 : 32) + (index % 3) * 13;
      const x = 854 + index * 131 + Math.sin(worldTime * .31 + index * 1.06) * 28;
      const y = 243 + index % 3 * 106 + Math.cos(worldTime * .48 + index) * 22;
      context.globalAlpha = scene === 7 ? .20 + .31 * (Math.sin(worldTime * 1.15 + index * 2.7) + 1) / 2 : .24;
      context.drawImage(eyeGlow, x - radius * 2, y - radius * 2, radius * 4, radius * 4);
      context.strokeStyle = '#9ad9d2dd';
      context.lineWidth = 1.45;
      context.beginPath();
      for (let point = 0; point <= 36; point++) {
        const angle = point / 36 * Math.PI * 2;
        const r = radius * (.93 + Math.sin(angle * 5 + worldTime + index) * .09);
        const dx = Math.cos(angle) * r;
        const dy = Math.sin(angle) * r * 1.25;
        if (!point) context.moveTo(x + dx, y + dy);
        else context.lineTo(x + dx, y + dy);
      }
      context.closePath();
      context.stroke();
      for (let hair = 0; hair < 13; hair++) {
        const angle = hair * Math.PI * 2 / 13;
        context.beginPath();
        context.moveTo(x + Math.cos(angle) * radius * .8, y + Math.sin(angle) * radius * .9);
        context.quadraticCurveTo(x + Math.cos(angle - .18) * radius * 1.22, y + Math.sin(angle - .18) * radius * 1.35,
          x + Math.cos(angle + .13) * radius * 1.5, y + Math.sin(angle + .13) * radius * 1.6);
        context.stroke();
      }
    }
    context.globalAlpha = 1;
  }

  function flakePosition(flake, time) {
    const phase = (flake.phase + time * flake.speed) % 1;
    const fan = Math.sin(time * .77 + phase * 5.8 + flake.motion) * (.018 + phase * .038);
    const flow = Math.sin(phase * 2.05) * .135 + phase * .04;
    const x = .18 + flake.x * .58 + flow + fan;
    const y = .05 + phase * .86;
    if (!fateMix) return { x, y, phase, opacity: 1, size: 1 };
    const fork = clamp((phase - .38) / .37);
    const rate = fork * fork * (3 - 2 * fork) * fateMix;
    const fate = flake.x < .34 ? 'eaten' : flake.x > .64 ? 'broken-down' : 'sinking';
    if (fate === 'eaten') return { x: lerp(x, .23, rate), y: lerp(y, .59, rate), phase, fate,
      opacity: 1 - clamp((phase - .65) / .23) * fateMix * .95, size: 1 - rate * .43 };
    if (fate === 'broken-down') return { x: lerp(x, .81 + fan * 1.6, rate), y: lerp(y, .60 + fan * 2, rate), phase, fate,
      opacity: 1 - clamp((phase - .62) / .30) * fateMix * .65, size: 1 - rate * .64 };
    return { x, y, phase, fate, opacity: 1, size: 1 };
  }

  function paintSnowFates() {
    if (!fateMix) return;
    context.save();
    const feeder = { x: areaX(.23), y: areaY(.59) };
    const breakup = { x: areaX(.81), y: areaY(.60) };
    context.globalAlpha = fateMix * .51;
    context.strokeStyle = '#82c5be';
    context.lineWidth = 1.4;
    context.beginPath();
    context.moveTo(feeder.x - 68, feeder.y + 55);
    context.bezierCurveTo(feeder.x - 11, feeder.y + 24, feeder.x - 49, feeder.y - 19, feeder.x, feeder.y);
    context.bezierCurveTo(feeder.x + 52, feeder.y - 56, feeder.x + 63, feeder.y - 11, feeder.x + 28, feeder.y + 24);
    context.bezierCurveTo(feeder.x - 9, feeder.y + 55, feeder.x + 31, feeder.y + 78, feeder.x + 59, feeder.y + 73);
    context.stroke();
    for (let ray = 0; ray < 7; ray++) {
      const x = feeder.x + ray * 5 - 15;
      context.beginPath();
      context.moveTo(x, feeder.y + 5);
      context.quadraticCurveTo(x - 2, feeder.y - 8, x - 12 - ray * 2, feeder.y - 29 - Math.sin(ray * .39) * 16);
      context.stroke();
    }
    context.globalAlpha = fateMix * .52;
    for (let i = 0; i < 13; i++) {
      const x = breakup.x + Math.sin(i * 11.08 + worldTime * .43) * (13 + i * 3);
      const y = breakup.y + Math.sin(i * 3.18 + worldTime * .72) * (18 + i * 2.8);
      context.globalAlpha = fateMix * (.27 + i % 5 * .05);
      context.drawImage(eyeGlow, x - 11, y - 9, 21, 18);
      context.fillStyle = '#9ec9bf';
      context.fillRect(x - 1, y - 1, 2, 2);
    }
    context.restore();
  }

  function paintSnow() {
    paintSnowFates();
    let selected;
    for (const flake of flakes) {
      const position = flakePosition(flake, snow.time);
      const x = areaX(position.x);
      const y = areaY(position.y);
      const focus = snow.selectedId === flake.id;
      if (focus) selected = { id: flake.id, ...position };
      const opacity = Math.max(focus ? .62 : 0, position.opacity);
      if (focus || flake.radius > 2.8) {
        context.globalAlpha = opacity * (focus ? .71 : .36);
        const size = focus ? 51 : 17 + flake.radius * 3;
        context.drawImage(sediment, x - size / 2, y - size / 2, size, size);
      }
      context.globalAlpha = opacity;
      context.fillStyle = focus ? '#fee0ae' : `rgba(204,216,201,${.19 + flake.radius * .115})`;
      context.beginPath();
      const radius = flake.radius * position.size;
      context.ellipse(x, y, radius * (focus ? 1.8 : 1), radius * 1.57, .19 + Math.sin(flake.motion + snow.time) * .3, 0, Math.PI * 2);
      context.fill();
      if (flake.radius > 2.4) {
        context.fillStyle = '#d7e3cc87';
        context.fillRect(x - 3.5, y + 2.25, 1.8, 1.7);
        context.fillRect(x + 3.8, y + 1.04, 1.1, 2.1);
      }
    }
    context.globalAlpha = 1;
    if (selected) {
      const x = areaX(selected.x);
      const y = areaY(selected.y);
      context.strokeStyle = '#ecca9593';
      context.lineWidth = 1.6;
      context.beginPath();
      context.arc(x, y, 23, -.74, 2.36);
      context.moveTo(x + 30, y + 12);
      context.lineTo(x + 53, y + 34);
      context.lineTo(x + 92, y + 34);
      context.stroke();
    }
    return selected;
  }

  function paintVent(quiet) {
    context.save();
    const floor = 510 + camera * 84;
    const landFade = quiet ? .32 : .89;
    context.globalAlpha = landFade;
    context.drawImage(terrain, 545, floor - 33, 1225, 490);
    if (quiet) { context.restore(); return; }
    const chimney = new view.Path2D(`M${1161 + camera * 32},779 C1177,738 1179,632 1185,605 L1218,579 L1240,540 L1291,526 L1307,548 L1302,586 L1327,637 L1329,678 L1380,781 Z`);
    const mineral = context.createLinearGradient(1129, 521, 1385, 784);
    mineral.addColorStop(0, '#9c8e71');
    mineral.addColorStop(.31, '#5d6460');
    mineral.addColorStop(.58, '#33464c');
    mineral.addColorStop(1, '#1d2831');
    context.fillStyle = mineral;
    context.fill(chimney);
    context.save();
    context.clip(chimney);
    const grain = seeded(7219);
    for (let vein = 0; vein < 120; vein++) {
      const x = 1160 + grain() * 238;
      const y = 519 + grain() * 262;
      const length = 7 + grain() * 63;
      context.strokeStyle = vein % 5 === 0 ? '#baa57c5c' : '#111c2463';
      context.lineWidth = .8 + grain() * 3;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + length * .39, y - length * .30);
      context.lineTo(x + length * .71, y - length * .24);
      context.lineTo(x + length, y - length * .56);
      context.stroke();
    }
    context.restore();
    context.fillStyle = '#152329';
    context.beginPath();
    context.ellipse(1273, 539, 28, 10, -.17, 0, Math.PI * 2);
    context.fill();
    for (const cloud of plumes) {
      const age = (cloud.progress + worldTime * cloud.speed) % 1;
      const lift = 360 * age;
      const x = 1272 + cloud.drift * (10 + age * 57) - age * age * 116
        + Math.sin(age * 7.8 + worldTime * .51 + cloud.offset) * (4 + age * 43);
      const y = 538 - lift;
      const size = (20 + age * 85) * cloud.size;
      context.globalAlpha = .22 * Math.sin(Math.PI * age) * (1.14 - age * .52);
      context.drawImage(warmSmoke, x - size * .5, y - size * .5, size, size);
    }
    context.restore();
  }

  function paint(time) {
    frame = 0;
    if (disposed || document.hidden) { lastTime = undefined; return; }
    const elapsed = lastTime === undefined ? 0 : clamp((time - lastTime) / 1000, 0, .075);
    lastTime = time;
    const quiet = quietScenes.has(scene);
    const target = extent[scene - 1];
    const moving = active && !reduced;
    const settling = Math.abs(target - depth) > .6;
    depth = moving && settling ? lerp(depth, target, 1 - Math.exp(-3.8 * elapsed)) : target;
    camera = clamp(Math.log2(1 + depth / 95) / 5.2);
    if (moving) worldTime += elapsed;
    const snowScene = scene === 10 || scene === 11 || scene === 17;
    if (moving && snowScene && !snow.paused) snow.time += elapsed;
    fateMix = scene === 11 || scene === 17 ? (moving ? lerp(fateMix, 1, 1 - Math.exp(-3.8 * elapsed)) : 1) : 0;
    const sun = Math.exp(-depth / 585);
    context.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    paintWater(sun);
    paintSuspension(quiet);
    if (scene === 3 || scene === 7) paintPlankton();
    const illumination = scene === 5 || scene === 6 ? paintLanternfish(scene === 6) : 0;
    if (scene >= 13 && scene <= 17) paintVent(quiet);
    const selected = snowScene ? paintSnow() : null;
    drawCount++;
    visual = { scene, drawCount, revision, depth: Math.round(depth), quiet,
      light: { ...light, illumination }, snow: { paused: snow.paused, selectedId: snow.selectedId,
        selectedPhase: selected?.phase ?? null, selectedX: selected?.x ?? null, selectedY: selected?.y ?? null,
        ...(selected?.fate ? { selectedFate: selected.fate } : {}) } };
    onDraw?.(visual);
    if (moving && (!quiet || settling)) schedule();
    else lastTime = undefined;
  }

  function schedule() {
    if (!frame && !disposed && !document.hidden) frame = view.requestAnimationFrame(paint);
  }

  function resize() {
    const cssWidth = canvas.clientWidth || width;
    const cssHeight = canvas.clientHeight || height;
    const density = Math.min(view.devicePixelRatio || 1, 1.65, 2160 / cssWidth, 1215 / cssHeight);
    const nextWidth = Math.max(1, Math.round(cssWidth * density));
    const nextHeight = Math.max(1, Math.round(cssHeight * density));
    if (canvas.width !== nextWidth) canvas.width = nextWidth;
    if (canvas.height !== nextHeight) canvas.height = nextHeight;
    schedule();
  }

  function chooseFlake(x, y) {
    let closest = Infinity;
    for (const flake of flakes) {
      const position = flakePosition(flake, snow.time);
      const distance = Math.hypot((x - position.x) * area.width, (y - position.y) * area.height);
      if (distance >= closest) continue;
      snow.selectedId = flake.id;
      closest = distance;
    }
  }

  function controlFacts() {
    return { paused: snow.paused, selectedId: snow.selectedId };
  }

  function action(input) {
    switch (input?.type) {
      case 'light.move':
        if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return;
        light.x = clamp(input.x);
        light.y = clamp(input.y);
        break;
      case 'light.red':
      case 'light.belly':
        if (!Number.isFinite(input.value)) return;
        light[input.type === 'light.red' ? 'red' : 'belly'] = clamp(input.value);
        break;
      case 'snow.pause':
        snow.paused = Boolean(input.value);
        break;
      case 'snow.select':
        if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return;
        chooseFlake(clamp(input.x), clamp(input.y));
        break;
      case 'snow.reset':
        snow.time = 0;
        snow.selectedId = null;
        snow.paused = false;
        break;
      default:
        return;
    }
    revision++;
    schedule();
    return controlFacts();
  }

  const observer = new view.ResizeObserver(resize);
  observer.observe(canvas);
  const preferenceChanged = event => { if (reducedMotion === undefined) { reduced = event.matches; schedule(); } };
  motion.addEventListener('change', preferenceChanged);
  document.addEventListener('visibilitychange', schedule);
  resize();

  return {
    setScene(value) {
      if (!Number.isInteger(value) || value < 1 || value > extent.length || value === scene) return;
      scene = value;
      revision++;
      schedule();
    },
    setActive(value) {
      if (value === active) return;
      active = value;
      lastTime = undefined;
      schedule();
    },
    action,
    controlFacts,
    resize,
    read: () => visual,
    dispose() {
      disposed = true;
      view.cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener('change', preferenceChanged);
      document.removeEventListener('visibilitychange', schedule);
    },
  };
}

export function buildStageHTML() {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>持续水体与深海观察</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#071521;pointer-events:none}canvas{display:block;width:100%;height:100%;pointer-events:none}</style><body><canvas data-blue-world aria-hidden="true"></canvas><script>document.documentElement.dataset.blueStageShell=""</script></body></html>';
}

export function buildStageEnhancement({ locationMap }) {
  return `const mountStage = ${mountStage.toString()};
const locations = ${JSON.stringify(locationMap)};
export default function enhance({ root, scope, teacherController }) {
  const canvas = root.querySelector('[data-blue-world]') ?? root.ownerDocument.querySelector('[data-blue-world]');
  if (!canvas) throw new Error('持续水体画布未装入全局层');
  const view = canvas.ownerDocument.defaultView;
  let markedRevision = -1;
  const stage = mountStage(canvas, { initialScene: locations[teacherController?.readLocation()] ?? 1,
    onDraw(snapshot) {
      view.__blueBenchmarkDraw?.(snapshot);
      if (snapshot.revision === markedRevision) return;
      markedRevision = snapshot.revision;
      canvas.dataset.blueScene = String(snapshot.scene);
      canvas.dataset.blueRevision = String(snapshot.revision);
      view.performance.mark('blue-stage-visible', { detail: { scene: snapshot.scene, revision: snapshot.revision } });
    },
  });
  view.__blueStage = stage;
  teacherController?.subscribe(() => stage.setScene(locations[teacherController.readLocation()]));
  scope.state.set('blue-descent.instrument', stage.controlFacts());
  scope.events.subscribe('blue-descent.action', action => {
    const facts = stage.action(action);
    if (facts && action.type.startsWith('snow.')) scope.state.set('blue-descent.instrument', facts);
  });
  scope.events.subscribe('__runtime.activity', activity => stage.setActive(Boolean(activity?.playing && activity?.visible)));
  return () => { if (view.__blueStage === stage) delete view.__blueStage; stage.dispose(); };
}
`;
}
