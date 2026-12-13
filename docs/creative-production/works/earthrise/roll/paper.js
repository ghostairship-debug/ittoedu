(() => {
  const textures = new WeakMap();
  const clamp = (value, limit = 1) => Math.max(0, Math.min(limit, value));

  function makeFace(width, height, reverse) {
    const face = document.createElement('canvas');
    face.width = width;
    face.height = height;
    const ink = face.getContext('2d');
    const light = ink.createLinearGradient(0, 0, width * .83, height);
    light.addColorStop(0, reverse ? '#ede0c1' : '#f7efdb');
    light.addColorStop(.46, reverse ? '#ddd0ae' : '#efe3c7');
    light.addColorStop(1, reverse ? '#cebd97' : '#e4d4b3');
    ink.fillStyle = light;
    ink.fillRect(0, 0, width, height);

    // Paper fibre is baked once. Thin marks stay fixed in material space as the page bends.
    let seed = reverse ? 6927 : 2731;
    const grain = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let index = 0; index < width * height * .21; index++) {
      const x = grain() * width;
      const y = grain() * height;
      ink.fillStyle = grain() < .52 ? '#fcf3da' : '#796141';
      ink.globalAlpha = grain() * .125;
      ink.fillRect(x, y, .17 + grain() * 2.8, .2 + grain() * .85);
    }
    ink.globalAlpha = 1;

    const margin = width * .071;
    const right = width - margin;
    const rule = (y, colour = '#574e483b') => {
      ink.strokeStyle = colour;
      ink.beginPath();
      ink.moveTo(margin, y);
      ink.lineTo(right, y);
      ink.stroke();
    };
    ink.lineWidth = 1;
    ink.strokeStyle = '#72562c38';
    ink.strokeRect(2.5, 2.5, width - 5, height - 5);
    rule(height * .1);
    rule(height * .86);

    if (reverse) {
      for (let y = height * .16; y < height * .84; y += height * .057) rule(y, '#7e6b4b16');
    } else {
      ink.fillStyle = '#665641';
      ink.font = `500 ${width * .015}px monospace`;
      ink.fillText('APOLLO 8  /  PHOTOGRAPHIC RECORD', margin, height * .073);
      ink.textAlign = 'right';
      ink.fillText('24 DEC 1968', right, height * .073);

      ink.textAlign = 'left';
      ink.font = `500 ${width * .014}px monospace`;
      ink.fillStyle = '#8e513a';
      ink.fillText('AS08   /   LUNAR ORBIT 04', margin, height * .39);
      ink.fillStyle = '#31271c';
      ink.font = `${Math.min(width * .077, height * .124)}px Georgia, serif`;
      ink.fillText('Contact sheet', margin - 2, height * .565);
      rule(height * .619, '#8c6b4654');

      ink.font = `500 ${width * .014}px monospace`;
      ink.fillStyle = '#665641';
      ink.fillText('AS08-13-2329   /   AS08-14-2383   /   AS08-14-2384', margin, height * .68);
      ink.fillText('APOLLO 8 IMAGE ARCHIVE', margin, height * .914);
      ink.textAlign = 'right';
      ink.fillText('01–03', right, height * .914);
    }
    return face;
  }

  function pageFor(canvas, width, height) {
    const previous = textures.get(canvas);
    if (previous && Math.abs(previous.ratio - width / height) < .02) return previous;

    const textureWidth = 950;
    const textureHeight = Math.min(1600, Math.max(380, Math.round(textureWidth * height / width)));
    const page = {
      ratio: width / height,
      front: makeFace(textureWidth, textureHeight, false),
      back: makeFace(textureWidth, textureHeight, true),
    };
    textures.set(canvas, page);
    return page;
  }

  function makeProjector(sheetWidth, sheetHeight, progress) {
    const crease = sheetWidth * (.995 - 1.215 * progress);
    const radius = sheetWidth * (.097 + Math.sin(progress * Math.PI) * .081);

    return sourceX => {
      const angle = clamp((sourceX - crease) / radius, Math.PI);
      const beyondBend = Math.max(0, sourceX - crease - Math.PI * radius);
      const x = sourceX < crease ? sourceX : crease + radius * Math.sin(angle) - beyondBend;
      const depth = radius * (1 - Math.cos(angle));
      const perspective = 1 + depth / sheetWidth * .27;
      const liftedX = (x - sheetWidth * .45) * perspective + sheetWidth * .45;
      return {
        angle,
        x: liftedX + depth * .074,
        y: -depth * .235,
        bottomX: liftedX - depth * .145,
        bottomY: sheetHeight - depth * .135,
      };
    };
  }

  function castShadow(context, width, height, progress) {
    const left = width * (.91 - 1.05 * progress);
    const right = left + width * (.09 + .39 * Math.sin(Math.PI * progress));
    const strength = Math.min(.62, Math.sin(Math.PI * progress) * .77);
    const light = context.createLinearGradient(left, 0, right, height * .082);
    light.addColorStop(0, 'rgba(31,23,15,0)');
    light.addColorStop(.47, `rgba(32,24,15,${strength})`);
    light.addColorStop(.76, `rgba(37,26,15,${strength * .44})`);
    light.addColorStop(1, 'rgba(44,36,26,0)');
    context.fillStyle = light;
    context.fillRect(left, 0, right - left + width * .075, height);
  }

  function paintBand(context, first, last, face, sheetWidth, sheetHeight, sourceX, extent) {
    const average = (first.angle + last.angle) / 2;
    const normal = Math.cos(average);
    const reverse = average > Math.PI / 2;
    const leanX = last.x - first.x;
    const leanY = last.y - first.y;
    const drawWidth = Math.hypot(leanX, leanY);
    if (drawWidth < .08) return;

    context.save();
    context.transform(leanX / extent, leanY / extent, (first.bottomX - first.x) / sheetHeight,
      (first.bottomY - first.y) / sheetHeight, first.x, first.y);
    const overlap = Math.min(.85 * extent, 1.5 * extent / drawWidth);
    const sample = face.width * sourceX / sheetWidth;
    const sampleWidth = Math.min(face.width - sample, face.width * (extent + overlap) / sheetWidth);
    context.drawImage(face, sample, 0, sampleWidth, face.height, 0, 0, extent + overlap, sheetHeight);

    // The dark trough, paper edge and back catch light at different points of the roll.
    const shadow = reverse ? .12 + Math.abs(normal) * .14 : (1 - normal) * .28;
    if (shadow > .004) {
      context.fillStyle = `rgba(64,43,22,${shadow})`;
      context.fillRect(0, 0, extent + overlap, sheetHeight);
    }
    const edgeLight = Math.max(0, 1 - Math.abs(average - 1.275) / .39) * .42;
    if (edgeLight > .004) {
      context.fillStyle = `rgba(255,249,220,${edgeLight})`;
      context.fillRect(0, 0, extent + overlap, sheetHeight);
    }
    context.restore();
  }

  window.drawEarthrisePaper = (canvas, requestedProgress) => {
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelsX = Math.round(width * ratio);
    const pixelsY = Math.round(height * ratio);
    if (canvas.width !== pixelsX) canvas.width = pixelsX;
    if (canvas.height !== pixelsY) canvas.height = pixelsY;

    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const progress = clamp(requestedProgress);
    if (progress >= 1) return;

    const inset = Math.min(14, width * .016);
    const sheetWidth = width - inset * 2;
    const sheetHeight = height - inset * 2;
    const paper = pageFor(canvas, sheetWidth, sheetHeight);
    context.save();
    context.translate(inset, inset);
    if (progress <= .002) {
      context.shadowColor = '#19120f5c';
      context.shadowBlur = 18;
      context.shadowOffsetY = 4;
      context.drawImage(paper.front, 0, 0, sheetWidth, sheetHeight);
      context.restore();
      return;
    }

    castShadow(context, sheetWidth, sheetHeight, progress);
    const project = makeProjector(sheetWidth, sheetHeight, progress);
    const slices = Math.max(78, Math.min(168, Math.ceil(sheetWidth / 6)));
    const extent = sheetWidth / slices;
    let first = project(0);
    for (let index = 0; index < slices; index++) {
      const sourceX = index * extent;
      const last = project(sourceX + extent);
      const texture = first.angle + last.angle > Math.PI ? paper.back : paper.front;
      paintBand(context, first, last, texture, sheetWidth, sheetHeight, sourceX, extent);
      first = last;
    }
    context.restore();
  };
})();
