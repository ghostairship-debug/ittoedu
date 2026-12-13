var drawOpticalStage = (() => {
  const width = 1600;
  const height = 900;
  const bounds = { left: 240, top: 230, right: 1300, bottom: 656 };
  const palettes = [
    { key: '165,211,238', metal: '222,160,100', spill: '44,108,156' },
    { key: '163,227,216', metal: '228,178,109', spill: '44,124,133' },
    { key: '154,220,255', metal: '198,171,128', spill: '54,122,172' },
    { key: '132,232,224', metal: '191,153,244', spill: '82,55,140' },
    { key: '214,134,114', metal: '246,137,102', spill: '149,48,36' },
  ];
  const clr = (channels, alpha) => `rgba(${channels},${alpha})`;
  let plate;

  function gradient(ctx, x1, y1, x2, y2, stops) {
    const value = ctx.createLinearGradient(x1, y1, x2, y2);
    for (const [at, tint] of stops) value.addColorStop(at, tint);
    return value;
  }

  function path(ctx, points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
  }

  function stroke(ctx, points, tint, weight = 1) {
    path(ctx, points);
    ctx.strokeStyle = tint;
    ctx.lineWidth = weight;
    ctx.stroke();
  }

  function fill(ctx, points, tint) {
    path(ctx, points);
    ctx.closePath();
    ctx.fillStyle = tint;
    ctx.fill();
  }

  function rect(ctx, x, y, w, h, tint) {
    ctx.fillStyle = tint;
    ctx.fillRect(x, y, w, h);
  }

  function oval(ctx, x, y, rx, ry, tint) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = tint;
    ctx.fill();
  }

  function glow(ctx, x, y, rx, ry, channels, alpha, rotation = 0) {
    if (alpha <= 0) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.scale(rx, ry);
    const bloom = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [position, intensity] of [[0, 1], [.28, .63], [.68, .12], [1, 0]]) {
      bloom.addColorStop(position, clr(channels, alpha * intensity));
    }
    rect(ctx, -1, -1, 2, 2, bloom);
    ctx.restore();
  }

  function roundedRect(ctx, x, y, w, h, radius, tint, edge) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = tint;
    ctx.fill();
    if (edge) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = edge;
      ctx.stroke();
    }
  }

  function nut(ctx, x, y, radius, angle) {
    oval(ctx, x, y + 1, radius + 1.1, radius + .5, '#04080c');
    oval(ctx, x, y, radius, radius * .94, gradient(ctx, x, y - radius, x, y + radius, [
      [0, '#858885'], [.26, '#475050'], [.7, '#192024'], [1, '#687477'],
    ]));
    const dx = Math.cos(angle) * radius * .6;
    const dy = Math.sin(angle) * radius * .6;
    stroke(ctx, [[x - dx, y - dy], [x + dx, y + dy]], '#0b1417', radius * .32);
  }

  function texture(ctx) {
    let seed = 18434;
    function noise() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }
    for (let i = 0; i < 24700; i++) {
      const x = noise() * width;
      const y = noise() * height;
      const brightness = noise();
      ctx.globalAlpha = .018 + noise() * .075;
      rect(ctx, x, y, .65 + noise() * 1.3, .65 + noise() * 1.05, brightness > .46 ? '#a5b8b5' : '#000305');
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < 172; i++) {
      const x = noise() * width;
      const y = 504 + noise() * 250;
      const length = 3 + noise() ** 4 * 113;
      stroke(ctx, [[x, y], [x + length, y - length * .065]], clr('125,146,150', .02 + noise() * .06), .7);
    }
  }

  function room(ctx) {
    rect(ctx, 0, 0, width, height, gradient(ctx, 0, 60, 0, height, [
      [0, '#06090e'], [.19, '#0b131b'], [.64, '#151f26'], [.91, '#090e15'], [1, '#05080e'],
    ]));
    glow(ctx, 1339, 264, 511, 326, '66,117,143', .34, -.4);
    glow(ctx, 487, 658, 563, 163, '79,100,115', .20, .07);
    glow(ctx, 1172, 683, 509, 104, '61,111,132', .25, -.023);
    glow(ctx, 205, 496, 378, 264, '108,75,46', .17, -.18);
    fill(ctx, [[0, 205], [1600, 168], [1600, 205], [0, 251]], gradient(ctx, 0, 169, 0, 263, [
      [0, '#0e18228f'], [.57, '#111a214f'], [.60, '#667a8525'], [1, '#536d7c00'],
    ]));
    const lamps = [
      [1198, 167, 101, 5, .13], [1379, 157, 61, 6, .17], [1531, 149, 64, 9, .19],
      [1470, 209, 183, 30, .13],
    ];
    for (const [x, y, w, h, opacity] of lamps) glow(ctx, x, y, w, h, '127,186,208', opacity, -.056);
    fill(ctx, [[0, 630], [1600, 533], [1600, 900], [0, 900]], gradient(ctx, 0, 552, 0, 889, [
      [0, '#323e4500'], [.36, '#0b101774'], [1, '#03060bb5'],
    ]));
    stroke(ctx, [[0, 625], [1600, 540]], '#5f788431');
    stroke(ctx, [[0, 633], [1600, 548]], '#04070b86', 2);
    glow(ctx, 20, 58, 930, 234, '0,3,8', .58);
    glow(ctx, 800, 887, 987, 161, '0,3,8', .77);
  }

  function rail(ctx) {
    const top = [[69, 693], [1538, 684], [1588, 729], [19, 738]];
    const lip = [[19, 738], [1588, 729], [1588, 738], [19, 747]];
    glow(ctx, 820, 738, 788, 54, '0,0,0', .73, -.006);
    fill(ctx, top, gradient(ctx, 0, 682, 0, 739, [
      [0, '#354149'], [.16, '#1b262e'], [.21, '#2e3940'], [.43, '#0b131a'], [.69, '#171f27'], [.78, '#263239'], [1, '#3a4245'],
    ]));
    fill(ctx, lip, gradient(ctx, 0, 729, 0, 747, [[0, '#454c4c'], [.26, '#141b22'], [1, '#060a10']]));
    fill(ctx, [[67, 712], [1549, 704], [1560, 714], [54, 724]], '#070d13');
    stroke(ctx, [[67, 712], [1549, 704]], '#04090e', 2);
    stroke(ctx, [[54, 724], [1560, 714]], '#637c8060');
    stroke(ctx, [[19, 738], [1588, 729]], '#b0bab551');
    const etch = '#a7b5b378';
    for (let i = 0; i <= 96; i++) {
      const x = 76 + i * 15.3;
      const y = 732 - i * .084;
      stroke(ctx, [[x, y], [x + 1, y - (i % 8 === 0 ? 7 : i % 4 === 0 ? 5 : 2.8)]], etch, i % 8 === 0 ? .9 : .65);
    }
    for (const x of [54, 193, 1375, 1558]) nut(ctx, x, 724 - x * .006, 3.6, x * .11);
  }

  function glass(ctx) {
    const { left: x, top: y, right: r, bottom: b } = bounds;
    glow(ctx, 800, 671, 616, 81, '0,0,0', .93);
    glow(ctx, 1050, 679, 463, 26, '107,178,192', .18, -.024);
    for (const foot of [275, 1200]) {
      fill(ctx, [[foot, 662], [foot + 75, 661], [foot + 90, 686], [foot - 4, 688]], gradient(ctx, 0, 659, 0, 690, [
        [0, '#0c151b'], [.46, '#303d40'], [.75, '#171e25'], [1, '#111820'],
      ]));
      stroke(ctx, [[foot - 4, 688], [foot + 90, 686]], '#02070b', 2);
    }
    const top = [[x, y], [x + 30, y - 27], [r + 30, y - 27], [r, y]];
    const end = [[r, y], [r + 30, y - 27], [r + 30, b - 27], [r, b]];
    fill(ctx, top, gradient(ctx, x, y - 28, r, y + 30, [
      [0, '#849093b8'], [.14, '#253b48a0'], [.42, '#3f5864c0'], [.69, '#27434eb0'], [.79, '#698997af'], [1, '#536873dd'],
    ]));
    fill(ctx, end, gradient(ctx, r - 1, y, r + 30, y, [
      [0, '#526d79'], [.13, '#627f89'], [.26, '#263747'], [.7, '#1c3040'], [1, '#8ba8ad'],
    ]));
    stroke(ctx, [[x + 30, y - 27], [r + 30, y - 27], [r + 30, b - 27]], '#9cb9c582', .95);
    stroke(ctx, [[r + 3, y + 4], [r + 25, y - 16], [r + 25, b - 31]], '#bfd6d43e', .8);
    stroke(ctx, [[x + 12, y - 11], [r + 12, y - 11]], '#b4d4d337', .66);

    const heel = [[x, b], [r, b], [r + 9, b + 23], [x + 9, b + 23]];
    fill(ctx, heel, gradient(ctx, 0, b, 0, b + 24, [
      [0, '#dce3d5'], [.09, '#5e8492'], [.26, '#142631'], [.49, '#314c5c'], [.63, '#0c1926'], [.73, '#273c4f'], [.94, '#344957'], [1, '#718c96'],
    ]));
    stroke(ctx, [[x + 4, b + 9], [r + 3, b + 9]], gradient(ctx, x, b, r, b, [
      [0, '#bc917c85'], [.17, '#51778237'], [.49, '#8bacc25f'], [.63, '#2f4c6009'], [.86, '#a2d0d9bf'], [1, '#c6dcd56f'],
    ]));

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, r - x, b - y);
    ctx.clip();
    rect(ctx, x, y, r - x, b - y, gradient(ctx, 310, 234, 1080, 747, [
      [0, '#273d49dd'], [.25, '#152530ed'], [.69, '#0a1720f3'], [1, '#233a46dd'],
    ]));
    glow(ctx, 1193, 282, 427, 148, '144,190,199', .16, -.27);
    glow(ctx, 788, 243, 547, 43, '170,215,223', .19, -.011);
    glow(ctx, 538, 414, 393, 249, '0,6,10', .49);
    glow(ctx, 414, 599, 381, 109, '57,107,127', .11, .16);
    glow(ctx, 1167, 657, 423, 85, '88,158,179', .20, -.22);
    fill(ctx, [[896, 230], [1037, 230], [608, 675], [525, 675]], gradient(ctx, 530, 639, 990, 226, [
      [0, '#a7d6e900'], [.37, '#a7d6e90c'], [1, '#bddbe516'],
    ]));
    fill(ctx, [[1087, 230], [1101, 230], [732, 656], [713, 656]], gradient(ctx, 647, 655, 1075, 229, [
      [0, '#bde6ee00'], [.66, '#bde6ee05'], [1, '#bde6ee12'],
    ]));
    stroke(ctx, [[x + 12, y + 66], [x + 12, b - 12], [x + 223, b - 12]], '#a5ccd03d', .76);
    stroke(ctx, [[r - 12, b - 253], [r - 12, b - 12], [r - 324, b - 12]], '#b3d2d449', .81);
    stroke(ctx, [[r - 12, y + 57], [r - 12, y + 12], [r - 233, y + 12]], '#c9e0dc56', .86);
    ctx.restore();
    stroke(ctx, [[x, b], [x, y], [r, y], [r, b], [x, b]], gradient(ctx, x, y, r, b, [
      [0, '#c0c7b1'], [.14, '#4f6b7d'], [.34, '#89a8ac'], [.60, '#3b5664'], [.85, '#99bec9'], [1, '#cbdfd9'],
    ]), 1.45);
    stroke(ctx, [[x + 3, b - 2], [x + 3, y + 3], [r - 3, y + 3], [r - 3, b - 2]], '#c5e7e735', .82);
    stroke(ctx, [[x, y + 15], [x, y], [x + 12, y]], '#f5e7c6b9', 1.15);
    stroke(ctx, [[r - 11, y], [r, y], [r, y + 14]], '#e7fbffd0', 1.35);
    glow(ctx, r + 1, 493, 8, 159, '186,222,230', .34);
    glow(ctx, 1219, 655, 109, 5, '175,228,239', .27);
  }

  function sourceTracks(ctx) {
    glow(ctx, 169, 556, 164, 66, '0,0,0', .66, -.09);
    ctx.beginPath();
    ctx.moveTo(-6, 581);
    ctx.bezierCurveTo(37, 580, 42, 595, 99, 567);
    ctx.bezierCurveTo(130, 552, 111, 538, 151, 512);
    ctx.lineWidth = 11;
    ctx.strokeStyle = '#060b11';
    ctx.stroke();
    ctx.lineWidth = 2.1;
    ctx.strokeStyle = '#49525085';
    ctx.stroke();
    const track = [[127, 366], [210, 350], [239, 367], [239, 532], [205, 554], [127, 552]];
    fill(ctx, track, gradient(ctx, 120, 403, 237, 522, [
      [0, '#293339'], [.19, '#181d22'], [.46, '#394244'], [.72, '#1c262f'], [1, '#090f18'],
    ]));
    stroke(ctx, track, '#8e97927c', .96);
    fill(ctx, [[190, 369], [225, 363], [225, 539], [191, 548]], gradient(ctx, 188, 415, 225, 415, [
      [0, '#05080b'], [.22, '#202a31'], [.34, '#667175'], [.53, '#212d35'], [.69, '#48565e'], [1, '#04090d'],
    ]));
    stroke(ctx, [[196, 373], [196, 543]], '#dbe6df4f', 1);
    stroke(ctx, [[224, 366], [224, 537]], '#99b3b74d', 1);
    for (const [x, y] of [[140, 377], [146, 538], [219, 513]]) nut(ctx, x, y, 4.3, y);
  }

  function sourceCarriage(ctx, y, angle, palette) {
    glow(ctx, 203, y + 24, 102, 34, '0,1,3', .64);
    ctx.save();
    ctx.translate(229, y);
    const spindle = [[-101, -20], [-18, -20], [7, -11], [11, 16], [-15, 22], [-101, 18]];
    fill(ctx, spindle, gradient(ctx, 0, -20, 0, 22, [
      [0, '#a39f8a'], [.13, '#57584e'], [.25, '#77776a'], [.40, '#343c3b'], [.68, '#0e151c'], [.92, '#3e4847'], [1, '#3a423e'],
    ]));
    stroke(ctx, [[-100, -20], [-18, -20], [7, -11]], '#c8bf9d81');
    stroke(ctx, [[-99, 15], [-20, 18], [9, 13]], '#697b7e80');
    for (let x = -87; x < -43; x += 5.8) {
      stroke(ctx, [[x, -17], [x, 14]], '#0b1417', 1.55);
      stroke(ctx, [[x + 1, -18], [x + 1, 14]], '#a6a59947', .7);
    }
    ctx.rotate(angle * Math.PI / 360);
    oval(ctx, 6, 1, 10, 19, '#111920');
    oval(ctx, 7, 0, 7, 16, gradient(ctx, 1, -15, 17, 15, [
      [0, '#bfbd9d'], [.29, '#434d4f'], [.49, '#172128'], [.8, '#566566'], [1, '#a5b09c'],
    ]));
    glow(ctx, 22, 0, 46, 23, palette.metal, .26);
    ctx.restore();
    stroke(ctx, [[243, y], [271, y]], '#ceb5827c', 1.2);
  }

  function receiverHousing(ctx) {
    glow(ctx, 1468, 570, 115, 42, '0,0,0', .89);
    const front = [[1393, 370], [1487, 355], [1518, 372], [1518, 515], [1488, 550], [1393, 535]];
    const steel = gradient(ctx, 1394, 390, 1519, 510, [
      [0, '#626868'], [.12, '#37454d'], [.21, '#18232c'], [.56, '#2b3d45'], [.79, '#132029'], [1, '#45545b'],
    ]);
    fill(ctx, front, steel);
    fill(ctx, [[1487, 355], [1518, 372], [1518, 515], [1488, 550]], gradient(ctx, 1487, 465, 1519, 465, [
      [0, '#677c80'], [.15, '#263843'], [.36, '#0d161e'], [.84, '#28333b'], [1, '#627475'],
    ]));
    stroke(ctx, front, '#869e9c7c');
    roundedRect(ctx, 1415, 368, 80, 155, 10, '#080f16', '#657b827b');
    roundedRect(ctx, 1423, 375, 64, 140, 8, '#131c24', '#34444c');
    for (let y = 383; y <= 517; y += 11) {
      stroke(ctx, [[1399, y], [1411, y - 1]], '#0b141b', 2.35);
      stroke(ctx, [[1399, y + 1], [1411, y]], '#6d7e7f79', .65);
    }
    for (const [x, y, radius] of [[1408, 372, 3.7], [1412, 534, 4.05], [1487, 532, 4.1], [1496, 371, 3.8]]) {
      nut(ctx, x, y, radius, (x + y) / 121);
    }
  }

  function filmTransport(ctx, channels, exposures, power, stage) {
    ctx.save();
    ctx.translate(1487, 542);
    ctx.transform(1, -.11, .40, 1, 0, 0);
    glow(ctx, 15, 49, 121, 88, '0,0,0', .73);
    roundedRect(ctx, -55, -11, 121, 91, 10, gradient(ctx, -46, 0, 57, 72, [
      [0, '#4a5458'], [.14, '#273137'], [.51, '#152027'], [.77, '#26363c'], [1, '#506165'],
    ]), '#6b7e7e85');
    roundedRect(ctx, -39, 0, 88, 68, 6, '#070e15', '#0a1119');
    roundedRect(ctx, -32, 3, 74, 116, 4, gradient(ctx, 0, 1, 0, 120, [
      [0, '#272325'], [.25, '#3f312f'], [.67, '#312627'], [1, '#563a34'],
    ]), '#8070627d');
    for (let y = 8; y <= 114; y += 10.5) {
      roundedRect(ctx, -28, y, 5.7, 4.9, .8, '#0c1116');
      roundedRect(ctx, 32, y, 5.7, 4.9, .8, '#0c1116');
    }
    for (let row = 0; row < 3; row++) {
      const y = 10 + row * 35;
      const captured = row < exposures;
      const opacity = captured ? .35 + power * .41 : .06;
      roundedRect(ctx, -20, y, 48, 27, 2, clr(channels[row % 2], opacity), '#9a897c29');
      if (captured) glow(ctx, 3, y + 10, 23, 10, channels[row % 2], .29, .17);
    }
    if (stage >= 3) {
      glow(ctx, 47, 17, 15, 10, channels[0], exposures ? .67 : .19);
      glow(ctx, 47, 29, 15, 10, channels[1], exposures > 1 ? .66 : .19);
      oval(ctx, 47, 17, 1.9, 1.85, clr(channels[0], exposures ? .91 : .37));
      oval(ctx, 47, 29, 1.9, 1.85, clr(channels[1], exposures > 1 ? .91 : .37));
    }
    ctx.restore();
  }

  function backdrop() {
    const surface = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = surface.getContext('2d', { alpha: false });
    room(ctx);
    rail(ctx);
    glass(ctx);
    sourceTracks(ctx);
    receiverHousing(ctx);
    texture(ctx);
    glow(ctx, -98, 490, 345, 678, '0,2,8', .61);
    glow(ctx, 1695, 683, 353, 511, '0,2,8', .54);
    return surface;
  }

  return function drawOpticalStage(ctx, state) {
    plate ??= backdrop();
    const stage = Math.max(0, Math.min(4, Math.floor(state.stage || 0)));
    const energy = Math.max(0, Math.min(1, state.energy || 0));
    const success = Math.max(0, Math.min(1, state.success || 0));
    const filmPower = Math.max(0, Math.min(1, state.filmPower ?? success));
    const exposures = Math.max(0, Math.min(2, state.shotCount ?? 0));
    const time = Number.isFinite(state.time) ? state.time : 0;
    const angle = Number.isFinite(state.angle) ? state.angle : 0;
    const sourceY = Number.isFinite(state.sourceY) ? state.sourceY : 443;
    const palette = palettes[stage];
    const channels = ['141,238,224', '193,146,250'];
    const pulseTint = stage === 3 ? channels[state.channel === 1 ? 1 : 0] : palette.key;
    const lightBreath = .86 + .14 * Math.cos(time * .97);

    ctx.save();
    ctx.drawImage(plate, 0, 0);
    if (stage === 4) rect(ctx, 0, 0, width, height, '#04061162');
    sourceCarriage(ctx, sourceY, angle, palette);
    if (stage >= 1) filmTransport(ctx, channels, exposures, filmPower, stage);

    ctx.globalCompositeOperation = 'screen';
    glow(ctx, 1346, 198, 416, 167, palette.spill, .33 * lightBreath, -.11);
    glow(ctx, 1484, 494, 158, 185, pulseTint, .075 + filmPower * .22, -.13);
    glow(ctx, 215, sourceY - 16, 153, 39, palette.metal, .14, .02);
    glow(ctx, 1237, 652, 209, 14, pulseTint, .08 + energy * .09 + success * .10, -.018);
    glow(ctx, 954 + angle * 2, bounds.top, 303, 10, palette.key, (.08 + energy * .045) * lightBreath);
    glow(ctx, 1082, 695, 311, 16, palette.spill, .10 + filmPower * .09, -.005);
    if (stage === 4) {
      glow(ctx, 1382, 329, 186, 382, palette.metal, .22 - .08 * lightBreath, .26);
      glow(ctx, 1210, 689, 419, 73, palette.metal, .18, -.065);
    }
    ctx.restore();
  };
})();
