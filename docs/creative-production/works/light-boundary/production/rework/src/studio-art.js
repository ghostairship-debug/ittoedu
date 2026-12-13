var studioArtwork = (() => {
  const width = 1600;
  const height = 900;
  const plate = { left: 240, top: 230, right: 1300, bottom: 656 };
  const paperSprites = new Map();
  let slabSprite;

  function surface(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas.getContext('2d');
  }

  function linear(ctx, x1, y1, x2, y2, stops) {
    const gradient = ctx.createLinearGradient(x1, y1, x2, y2);
    stops.forEach(([at, color]) => gradient.addColorStop(at, color));
    return gradient;
  }

  function radial(ctx, x, y, radius, stops) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    stops.forEach(([at, color]) => gradient.addColorStop(at, color));
    return gradient;
  }

  function line(ctx, points, color, thickness = 1) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.lineWidth = thickness;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function polygon(ctx, points, fill, outline) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (outline) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = outline;
      ctx.stroke();
    }
  }

  function ellipse(ctx, x, y, rx, ry, color) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function seededRandom(seed) {
    let state = seed;
    return () => {
      state = Math.imul(state, 1664525) + 1013904223 | 0;
      return (state >>> 0) / 4294967296;
    };
  }

  function paper(dark) {
    if (paperSprites.has(dark)) return paperSprites.get(dark);
    const ctx = surface(width, height);
    ctx.fillStyle = linear(ctx, 42, 100, 1548, 907, dark ? [
      [0, '#251d1d'], [.52, '#201919'], [1, '#10101a'],
    ] : [
      [0, '#FAF8F1'], [.43, '#F4F1E9'], [.78, '#EFEAE0'], [1, '#E8E2D6'],
    ]);
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = radial(ctx, dark ? 1205 : 381, dark ? 308 : 189, dark ? 650 : 817, dark ? [
      [0, '#ae5c3547'], [.55, '#7d432023'], [1, '#71330c00'],
    ] : [
      [0, '#fffef8ac'], [.62, '#fffef448'], [1, '#fffef400'],
    ]);
    ctx.fillRect(0, 0, width, height);

    const next = seededRandom(6803);
    const grain = ctx.getImageData(0, 0, width, height);
    for (let index = 0; index < grain.data.length; index += 4) {
      const fluctuation = (next() + next() - 1) * (dark ? 8 : 10);
      grain.data[index] += fluctuation;
      grain.data[index + 1] += fluctuation;
      grain.data[index + 2] += fluctuation;
    }
    ctx.putImageData(grain, 0, 0);
    for (let i = 0; i < 1850; i++) {
      const x = next() * width;
      const y = next() * height;
      const length = 1 + next() * 5;
      line(ctx, [[x, y], [x + length, y + length * (next() - .2)]],
        dark ? '#b59b9620' : (i % 3 ? '#786e5a12' : '#ffffff77'), .52);
    }
    paperSprites.set(dark, ctx.canvas);
    return ctx.canvas;
  }

  function glassBoard() {
    if (slabSprite) return slabSprite;
    const leftMargin = 54;
    const topMargin = 47;
    const ctx = surface(1220, 560);
    const { left: l, top: t, right: r, bottom: b } = plate;
    ctx.translate(leftMargin - l, topMargin - t);
    const corners = [[l + 4, t], [r - 11, t], [r, t + 11], [r, b - 4], [r - 4, b], [l + 4, b], [l, b - 4], [l, t + 4]];
    const side = [[l + 3, b], [r, b], [r, t + 11], [r + 8, t + 18], [r + 8, b + 10], [l + 10, b + 11], [l, b + 3]];
    ctx.save();
    ctx.shadowColor = '#61595d36';
    ctx.shadowOffsetX = 13;
    ctx.shadowOffsetY = 21;
    ctx.shadowBlur = 29;
    polygon(ctx, corners, '#d9d4cb71');
    ctx.restore();
    polygon(ctx, side, linear(ctx, l, b + 2, r + 14, b + 2, [
      [0, '#8a879873'], [.23, '#c0adc267'], [.61, '#f7f0e494'], [.91, '#d0c7caaf'], [1, '#9e98a3a7'],
    ]));
    polygon(ctx, corners, linear(ctx, l + 80, t, r - 70, b, [
      [0, '#FDFBFA91'], [.36, '#F8F6F93d'], [.64, '#E3DDEA55'], [1, '#E8E5E180'],
    ]), '#A29BA26d');

    ctx.save();
    polygon(ctx, corners, null);
    ctx.clip();
    const ceiling = linear(ctx, 619, 269, 702, 402, [
      [0, '#fffdf879'], [.63, '#fffefd2a'], [1, '#fffeff00'],
    ]);
    polygon(ctx, [[l - 17, t - 29], [1085, t - 39], [691, 339], [l - 49, 488]], ceiling);
    polygon(ctx, [[1101, 204], [1188, 210], [814, 443], [701, 482]],
      linear(ctx, 1000, 270, 1040, 347, [[0, '#fffefe83'], [1, '#ffffff04']]));
    ctx.fillStyle = radial(ctx, 1176, 593, 321, [[0, '#F7EBB62d'], [1, '#f7ebb600']]);
    ctx.fillRect(l, t, r - l, b - t);
    ctx.restore();

    line(ctx, [[l + 3, t + 6], [l + 3, b - 8]], '#FFFFFFdb', 1.7);
    line(ctx, [[l + 8, t + 4], [r - 15, t + 4], [r - 4, t + 14]], '#FFFFFFd6', 1.8);
    line(ctx, [[r - 2, t + 17], [r - 2, b - 4], [l + 13, b - 4]],
      linear(ctx, l, b, r, b, [[0, '#bdb4a97c'], [.55, '#fbfaf9ed'], [1, '#BAB1BE95']]), 1.3);
    line(ctx, [[r + 6, t + 21], [r + 6, b + 8], [l + 11, b + 9]], '#FFFEFF8e', 1.4);
    line(ctx, [[l + 8, t + 20], [l + 8, t + 10], [l + 34, t + 10]], '#ffffffa0');
    line(ctx, [[r - 37, b - 15], [r - 12, b - 15], [r - 12, b - 36]], '#fffafede');
    const random = seededRandom(73602);
    for (let i = 0; i < 23; i++) {
      const x = 995 + random() * 276;
      const y = b - 17 - random() * 7;
      line(ctx, [[x, y], [x + 2 + random() * 7, y - .5]], i % 2 ? '#7d6e8118' : '#fffaffd0', .58);
    }

    slabSprite = { source: ctx.canvas, x: l - leftMargin, y: t - topMargin };
    return slabSprite;
  }

  function emitter(ctx, x, y, angle) {
    ctx.save();
    const track = linear(ctx, x - 91, 330, x - 47, 517, [[0, '#e2ddd41a'], [.49, '#D6CFC3b3'], [1, '#e1dccf00']]);
    line(ctx, [[x - 66, 345], [x - 66, 539]], track, 2);
    line(ctx, [[x - 62, 345], [x - 62, 539]], '#FFFCF3ab', 1);
    ellipse(ctx, x - 64, 345, 3, 3, '#ADA6A34f');
    ellipse(ctx, x - 64, 539, 3, 3, '#ACA29D60');
    ctx.translate(x, y);
    ctx.rotate(Number.isFinite(angle) ? angle * Math.PI / 180 : 0);
    ctx.shadowColor = '#69566c3b';
    ctx.shadowBlur = 11;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = '#D0C8BD';
    ctx.beginPath();
    ctx.roundRect(-39, -12, 41, 24, 10);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    const finish = linear(ctx, 0, -11, 0, 12, [[0, '#FCFAF8'], [.45, '#ede8de'], [1, '#A8A1AB']]);
    ctx.fillStyle = finish;
    ctx.beginPath();
    ctx.roundRect(-40, -11, 40, 22, 9);
    ctx.fill();
    ellipse(ctx, -36, 0, 5, 9, '#DAD3CA');
    line(ctx, [[-26, -9], [-26, 9]], '#b3a9b68c', 1.1);
    ellipse(ctx, -3, 0, 6.5, 8.5, '#655A77');
    ellipse(ctx, -.5, 0, 3.5, 5.5, '#F6EBFD');
    ellipse(ctx, .3, -.7, 1.5, 2.3, '#FFFFFF');
    ctx.restore();
  }

  function absorberBlade(ctx) {
    const x = 758;
    const top = 408;
    const bottom = 478;
    const points = [[x - 5, top], [x + 4, top + 5], [x + 4, bottom - 4], [x - 5, bottom], [x - 8, bottom - 5], [x - 8, top + 4]];
    ctx.save();
    ctx.shadowColor = '#584B623d';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetX = 7;
    ctx.shadowOffsetY = 7;
    polygon(ctx, points, '#342B40');
    ctx.restore();
    polygon(ctx, points, linear(ctx, x - 7, top, x + 7, top, [[0, '#524857'], [.49, '#292437'], [1, '#74667F']]));
    line(ctx, [[x - 4, top + 3], [x - 4, bottom - 5]], '#E0DBDF51', .8);
  }

  function paperHolder(ctx, target, horizontal, active, ghost) {
    const { x, y, radius } = target;
    ctx.save();
    ctx.translate(x, y);
    if (horizontal) ctx.rotate((y < 443 ? -1 : 1) * Math.PI * .5);
    const h = radius + 8;
    const outline = [[-1.5, -h], [46, -h], [58, -h + 12], [58, h], [-1.5, h]];
    if (ghost) {
      polygon(ctx, outline, '#fffdf5c4', '#b6afc283');
      line(ctx, [[.5, -radius], [.5, radius]], '#b0a4c391', 1.2);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.shadowColor = '#76677a4d';
    ctx.shadowBlur = 13;
    ctx.shadowOffsetX = 7;
    ctx.shadowOffsetY = 9;
    polygon(ctx, outline, '#FFFFFF');
    ctx.restore();
    polygon(ctx, outline, linear(ctx, 0, -h, 64, h, [[0, '#fffefe'], [.45, '#f7f2ea'], [1, '#eee7d8']]), '#C5BBC1b0');
    polygon(ctx, [[1, -radius], [47, -radius], [50, -radius + 4], [50, radius], [1, radius]], active ?
      linear(ctx, 0, -radius, 50, radius, [[0, '#DBD9FE'], [.45, '#e9e1fc'], [1, '#F1E3F7']]) :
      linear(ctx, 0, -radius, 50, radius, [[0, '#E8E2ED'], [.42, '#F1EBF1'], [1, '#F1EAE0']]));
    line(ctx, [[0, -radius], [0, radius]], active ? '#6354A2' : '#B6AABD', active ? 1.55 : .95);
    line(ctx, [[49, -h + 3], [49, -h + 12], [56, -h + 12]], '#ffffffaf');
    ctx.restore();
  }

  function splitterFilm(ctx, tilt, orientation) {
    const axis = splitterAxis(tilt, orientation);
    const { x, y, halfLength } = splitterDesign;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(axis.y, axis.x));
    const shape = [[-halfLength, -4], [halfLength - 5, -4], [halfLength, 1], [halfLength, 5], [-halfLength + 3, 5], [-halfLength, 2]];
    ctx.shadowColor = '#4b465450';
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 7;
    ctx.shadowBlur = 8;
    polygon(ctx, shape, '#D4CDEA');
    ctx.shadowColor = 'transparent';
    polygon(ctx, shape, linear(ctx, -halfLength, 0, halfLength, 0,
      [[0, '#E3DEF9'], [.53, '#BBA9D4'], [.76, '#DAE7EC'], [1, '#a598ba']]), '#B8ACBE');
    line(ctx, [[-halfLength + 3, -2], [halfLength - 5, -2]], '#fffafa', 1.3);
    ellipse(ctx, 0, .5, 4.8, 4.8, '#9185a7');
    ellipse(ctx, -.6, -1, 2.3, 2.3, '#FDF7FF');
    ctx.restore();
  }

  function drawPaper(ctx, state = {}) {
    ctx.drawImage(paper(state.stage === 4), 0, 0);
  }

  function drawBench(ctx, { stage = 0, sourceY = 443, angle = 0, tilt = -36, orientation, solution } = {}) {
    if (stage === 4) return;
    const board = glassBoard();
    ctx.drawImage(board.source, board.x, board.y);
    emitter(ctx, 272, sourceY, angle);
    if (stage >= 1) absorberBlade(ctx);
    if (stage === 3) {
      const side = orientation === 1 || orientation === -1 ? orientation : null;
      const targets = splitterSensorTargets(side ?? 1);
      paperHolder(ctx, targets.a, false, solution?.sensors?.a?.hit, false);
      if (side) {
        paperHolder(ctx, targets.b, true, solution?.sensors?.b?.hit, false);
        splitterFilm(ctx, tilt, side);
      } else {
        paperHolder(ctx, targets.b, true, false, true);
        paperHolder(ctx, splitterSensorTargets(-1).b, true, false, true);
      }
    } else if (stage > 0) {
      paperHolder(ctx, { x: 1450, y: 443, radius: 42 }, false, solution?.ready, false);
    }
  }

  return { drawPaper, drawBench };
})();

var drawStudioPaper = studioArtwork.drawPaper;
var drawStudioBench = studioArtwork.drawBench;
