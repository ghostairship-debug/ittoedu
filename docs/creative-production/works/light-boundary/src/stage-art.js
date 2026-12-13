function drawOpticalStage(ctx, state) {
  const width = 1600;
  const height = 900;
  const stage = Math.max(0, Math.min(2, Math.floor(state.stage || 0)));
  const energy = Math.max(0, Math.min(1, state.energy || 0));
  const success = Math.max(0, Math.min(1, state.success || 0));
  const time = Number.isFinite(state.time) ? state.time : 0;
  const lightColors = ["132,224,239", "152,227,200", "249,202,131"];
  const lightColor = lightColors[stage];

  function path(painter, points) {
    painter.beginPath();
    painter.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i += 1) {
      painter.lineTo(points[i][0], points[i][1]);
    }
  }

  function line(painter, points, color, size = 1) {
    path(painter, points);
    painter.strokeStyle = color;
    painter.lineWidth = size;
    painter.stroke();
  }

  function polygon(painter, points, color) {
    path(painter, points);
    painter.closePath();
    painter.fillStyle = color;
    painter.fill();
  }

  function linear(painter, x1, y1, x2, y2, stops) {
    const gradient = painter.createLinearGradient(x1, y1, x2, y2);
    for (const [position, color] of stops) gradient.addColorStop(position, color);
    return gradient;
  }

  function bloom(painter, x, y, rx, ry, color, alpha, tilt = 0) {
    if (alpha <= 0) return;
    painter.save();
    painter.translate(x, y);
    painter.rotate(tilt);
    painter.scale(rx, ry);
    const gradient = painter.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, `rgba(${color},${alpha})`);
    gradient.addColorStop(0.27, `rgba(${color},${alpha * 0.58})`);
    gradient.addColorStop(0.64, `rgba(${color},${alpha * 0.12})`);
    gradient.addColorStop(1, `rgba(${color},0)`);
    painter.fillStyle = gradient;
    painter.fillRect(-1, -1, 2, 2);
    painter.restore();
  }

  function ellipse(painter, x, y, rx, ry, color) {
    painter.beginPath();
    painter.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    painter.fillStyle = color;
    painter.fill();
  }

  function screw(painter, x, y, radius, angle) {
    ellipse(painter, x + 0.6, y + 1.1, radius + 1, radius + 0.7, "#080d10");
    ellipse(painter, x, y, radius, radius * 0.91, linear(painter, x, y - radius, x, y + radius, [
      [0, "#7c8b8b"], [0.29, "#3f5053"], [0.83, "#1d282d"], [1, "#69818a"],
    ]));
    const dx = Math.cos(angle) * radius * 0.61;
    const dy = Math.sin(angle) * radius * 0.61;
    line(painter, [[x - dx, y - dy], [x + dx, y + dy]], "#101719", Math.max(1.1, radius / 3));
    line(painter, [[x - dx, y - dy + 1], [x + dx, y + dy + 1]], "#647575", 0.7);
  }

  function drawGlass(painter) {
    const x = 240;
    const y = 230;
    const right = 1300;
    const bottom = 656;
    const wallX = 8;
    const wallY = 23;

    bloom(painter, 792, 675, 615, 65, "0,0,0", 0.91);
    bloom(painter, 1053, 696, 365, 42, "95,203,223", 0.11);
    bloom(painter, 359, 681, 118, 20, "160,114,66", 0.12);
    for (const foot of [271, 1211]) {
      painter.fillStyle = linear(painter, foot, 665, foot, 691, [
        [0, "#020607"], [0.56, "#18272b"], [1, "#05090b"],
      ]);
      painter.fillRect(foot, 666, 64, 25);
      line(painter, [[foot + 5, 686.5], [foot + 56, 686.5]], "#263438", 1);
    }

    polygon(painter, [[x + 5, y + 2], [right, y], [right + wallX, y + wallY], [right + wallX, bottom + wallY], [x + wallX, bottom + wallY], [x, bottom]], "#0d181b");
    polygon(painter, [[right, y], [right + wallX, y + wallY], [right + wallX, bottom + wallY], [right, bottom]], linear(painter, right, y, right + 17, y, [
      [0, "#52757e"], [0.36, "#182e39"], [0.52, "#25414a"], [1, "#75969c"],
    ]));
    polygon(painter, [[x, bottom], [right, bottom], [right + wallX, bottom + wallY], [x + wallX, bottom + wallY]], linear(painter, x, bottom, x, bottom + wallY, [
      [0, "#7699a0"], [0.09, "#456873"], [0.21, "#121f29"], [0.4, "#223b46"],
      [0.59, "#0c1820"], [0.72, "#1f3844"], [0.89, "#16313a"], [1, "#54767b"],
    ]));
    polygon(painter, [[x, bottom + 5], [right + 2, bottom + 5], [right + 7, bottom + 15], [x + 7, bottom + 15]], linear(painter, 239, 661, 1310, 678, [
      [0, "rgba(230,193,133,0.33)"], [0.05, "rgba(91,152,167,0.1)"],
      [0.37, "rgba(91,152,167,0)"], [0.64, "rgba(91,152,167,0.12)"],
      [0.88, "rgba(126,218,234,0.32)"], [0.96, "rgba(126,218,234,0.06)"], [1, "rgba(218,242,220,0.4)"],
    ]));
    line(painter, [[x + 11, bottom + 19.5], [right + 4, bottom + 19.5]], linear(painter, 240, 676, 1310, 676, [
      [0, "rgba(132,217,211,0.22)"], [0.18, "rgba(132,217,211,0.04)"],
      [0.68, "rgba(132,217,211,0.13)"], [0.9, "rgba(132,217,211,0.38)"],
      [1, "rgba(132,217,211,0.08)"],
    ]), 0.8);

    painter.save();
    painter.beginPath();
    painter.rect(x, y, right - x, bottom - y);
    painter.clip();
    painter.fillStyle = linear(painter, 295, 248, 980, 747, [
      [0, "#202a30"], [0.23, "#162128"], [0.67, "#101b22"], [1, "#293e48"],
    ]);
    painter.fillRect(x, y, right - x, bottom - y);
    bloom(painter, 1180, 273, 320, 179, "80,158,174", 0.25, -0.27);
    bloom(painter, 554, 514, 365, 215, "4,7,10", 0.69);
    bloom(painter, 720, 248, 601, 82, "168,204,210", 0.20, -0.04);
    bloom(painter, 1249, 630, 264, 85, "97,182,193", 0.13);
    bloom(painter, 324, 248, 222, 132, "189,154,111", 0.09);
    bloom(painter, 329, 641, 169, 34, "163,117,76", 0.16, 0.03);
    polygon(painter, [[782, 230], [1027, 230], [623, 655], [467, 655]], linear(painter, 505, 550, 1038, 96, [
      [0, "rgba(199,228,227,0)"], [0.56, "rgba(199,228,227,0.018)"],
      [1, "rgba(199,228,227,0.1)"],
    ]));
    polygon(painter, [[1138, 230], [1161, 230], [786, 656], [767, 656]], linear(painter, 867, 578, 1115, 250, [
      [0, "rgba(163,205,210,0)"], [0.48, "rgba(163,205,210,0.012)"],
      [1, "rgba(163,205,210,0.051)"],
    ]));
    polygon(painter, [[240, 499], [240, 617], [535, 656], [724, 656]], linear(painter, 206, 542, 686, 669, [
      [0, "rgba(125,177,190,0.07)"], [0.46, "rgba(101,169,189,0.025)"], [1, "rgba(101,169,189,0)"],
    ]));
    line(painter, [[251.5, 282], [251.5, 644], [571, 644]], "rgba(163,210,219,0.13)", 0.8);
    line(painter, [[899, 644.5], [1288.5, 644.5], [1288.5, 397]], "rgba(170,212,221,0.18)", 0.8);
    line(painter, [[1288.5, 321], [1288.5, 242.5], [1112, 242.5]], "rgba(191,231,230,0.23)", 0.85);
    line(painter, [[600, 243.5], [474, 243.5]], "rgba(180,205,205,0.12)", 0.8);
    for (let i = 0; i < 31; i += 1) {
      const tick = 294.5 + i * 24.1;
      const length = i % 5 === 0 ? 8 : i % 5 === 2 ? 5 : 2.5;
      line(painter, [[tick, 640], [tick, 640 - length]], i % 5 === 0 ? "rgba(175,218,224,0.25)" : "rgba(166,203,211,0.13)", 0.8);
    }
    for (let i = 0; i < 14; i += 1) {
      const tick = 309.5 + i * 20.7;
      line(painter, [[1284, tick], [1284 - (i % 3 === 0 ? 8 : 3), tick]], "rgba(155,200,209,0.19)", 0.8);
    }
    painter.save();
    painter.translate(1208, 611);
    painter.rotate(-0.038);
    painter.fillStyle = "rgba(159,155,136,0.6)";
    painter.fillRect(-34, -10, 68, 20);
    painter.fillStyle = "rgba(34,37,36,0.6)";
    painter.fillRect(-29, -5, 20, 10);
    for (const mark of [[-1, 2.2], [3, 2.7], [9, 1], [13, 2], [17, 3], [22, 1], [25, 3]]) {
      painter.fillRect(mark[0], -5, mark[1], 10);
    }
    line(painter, [[-35, 10], [34, 10]], "rgba(10,15,15,0.7)");
    painter.restore();
    painter.restore();

    const topEdge = linear(painter, x, y, right, y, [
      [0, "#a1a39a"], [0.03, "#c4c8b8"], [0.12, "#6a858a"], [0.38, "#536b70"],
      [0.65, "#9baeb2"], [0.83, "#b5d4d9"], [0.92, "#7b9ea8"], [1, "#a0b9bb"],
    ]);
    line(painter, [[x + 0.5, bottom], [x + 0.5, y + 0.5], [right - 0.5, y + 0.5], [right - 0.5, bottom]], topEdge, 1.35);
    line(painter, [[x + 3.5, bottom], [x + 3.5, y + 3.5], [right - 3.5, y + 3.5], [right - 3.5, bottom]], "rgba(178,215,226,0.27)", 0.9);
    line(painter, [[x + 1, bottom - 0.5], [right + 1, bottom - 0.5]], linear(painter, x, bottom, right, bottom, [
      [0, "#8d9a91"], [0.08, "#5e7b80"], [0.38, "#4a6770"],
      [0.69, "#7ba8b3"], [0.87, "#94bcc7"], [1, "#aec5bf"],
    ]), 1.45);
    line(painter, [[x + 8.5, bottom + 22.5], [right + 7.5, bottom + 22.5], [right + 7.5, y + wallY]], "rgba(159,203,206,0.42)", 0.9);
    line(painter, [[x + 5, y], [x + 17, y]], "#e7dbc4", 1.8);
    line(painter, [[right - 6, y], [right, y], [right, y + 9]], "rgba(215,244,247,0.82)", 1.8);
    line(painter, [[x + 5, bottom + 8.5], [x + 196, bottom + 8.5]], linear(painter, x, bottom, x + 199, bottom, [
      [0, "rgba(204,156,96,0.57)"], [0.13, "rgba(193,162,106,0.25)"], [1, "rgba(163,141,108,0)"],
    ]), 1);
    bloom(painter, 1228, 656, 113, 7, "194,245,253", 0.16);
    bloom(painter, 244, 230, 47, 8, "247,225,187", 0.21);
  }

  function drawRail(painter) {
    const left = 46;
    const right = 1547;
    const top = 712;
    polygon(painter, [[left, top], [right, top - 9], [right + 23, top + 15], [left - 26, top + 26]], linear(painter, 30, 707, 1554, 748, [
      [0, "#111a21"], [0.15, "#243139"], [0.47, "#131e24"], [0.77, "#202f37"], [1, "#11191f"],
    ]));
    polygon(painter, [[left - 26, top + 26], [right + 23, top + 15], [right + 23, top + 21], [left - 26, top + 33]], "#070d11");
    line(painter, [[left, top + 0.5], [right, top - 8.5]], "rgba(156,177,176,0.23)");
    line(painter, [[left - 25, top + 26.5], [right + 23, top + 15.5]], "rgba(128,169,178,0.2)");
    for (let i = 0; i < 116; i += 1) {
      const x = 55 + i * 12.97;
      const y = 733.5 - i * 0.084;
      const large = i % 10 === 0;
      line(painter, [[x, y], [x + 1.1, y - (large ? 10 : i % 5 === 0 ? 6 : 3)]], large ? "rgba(173,191,187,0.57)" : "rgba(128,155,158,0.3)", large ? 1.05 : 0.75);
    }
    for (const x of [40, 205, 1406, 1542]) screw(painter, x, 724 - x * 0.006, 3.4, x * 0.17);
  }

  function drawLensFixture(painter, x, y, rotation, scale) {
    painter.save();
    painter.translate(x, y);
    painter.rotate(rotation);
    painter.scale(scale, scale);
    bloom(painter, -1, 24, 113, 50, "0,0,0", 0.77);
    bloom(painter, 26, 27, 73, 47, "36,124,148", 0.18);
    polygon(painter, [[-91, -30], [46, -30], [92, 12], [91, 37], [-50, 37], [-91, -3]], linear(painter, -3, -27, -3, 38, [
      [0, "#5a6262"], [0.19, "#313e43"], [0.54, "#151e24"], [1, "#0b1115"],
    ]));
    polygon(painter, [[-91, -30], [46, -30], [92, 12], [-49, 12]], linear(painter, -84, -38, 65, 26, [
      [0, "#273139"], [0.37, "#526265"], [0.62, "#263138"], [1, "#18242a"],
    ]));
    line(painter, [[-91, -30], [46, -30], [92, 12], [-49, 12], [-91, -30]], "rgba(159,171,165,0.5)", 1);
    line(painter, [[-46, 32], [84, 32]], "rgba(114,144,155,0.31)", 1);
    for (const position of [[-70, -20], [41, -20], [-36, 3], [72, 3]]) screw(painter, position[0], position[1], 3.6, position[0] * 0.1);

    const collar = linear(painter, 0, -49, 0, 18, [
      [0, "#687777"], [0.15, "#181e22"], [0.34, "#46585c"], [0.58, "#233339"], [0.82, "#0a1418"], [1, "#667a7d"],
    ]);
    painter.fillStyle = collar;
    painter.fillRect(-36, -49, 57, 67);
    for (let offset = -34; offset < 16; offset += 4) {
      line(painter, [[offset, -46], [offset, 14]], offset % 8 === -2 ? "#0e181c" : "#35464b", 1.7);
    }
    ellipse(painter, 20, -16, 22, 35, "#101c20");
    ellipse(painter, 22, -16, 21, 34, linear(painter, 22, -51, 22, 18, [
      [0, "#8e9c96"], [0.13, "#27383e"], [0.34, "#657879"], [0.52, "#1d3036"], [0.88, "#263a40"], [1, "#62777d"],
    ]));
    ellipse(painter, 25, -16, 16.5, 29, "#101f26");
    ellipse(painter, 25, -16, 14, 26, linear(painter, 18, -45, 39, 14, [
      [0, "#819f9f"], [0.18, "#314f58"], [0.37, "#142934"], [0.61, "#274656"], [0.76, "#172e3a"], [1, "#9ac0b7"],
    ]));
    bloom(painter, 26, -32, 13, 15, "126,224,242", 0.31, -0.31);
    bloom(painter, 28, 3, 11, 9, "192,218,170", 0.25, 0.41);
    painter.beginPath();
    painter.ellipse(25, -16, 12.5, 24, 0, 3.53, 4.61);
    painter.strokeStyle = "rgba(216,239,224,0.76)";
    painter.lineWidth = 1;
    painter.stroke();
    painter.beginPath();
    painter.ellipse(25, -16, 12.5, 24, 0, 0.29, 1.32);
    painter.strokeStyle = "rgba(149,227,236,0.47)";
    painter.stroke();
    painter.restore();
  }

  function drawIsolationSwitch(painter) {
    bloom(painter, 85, 564, 119, 39, "0,0,0", 0.67, -0.11);
    polygon(painter, [[-12, 514], [132, 502], [165, 525], [164, 549], [-12, 564]], linear(painter, 141, 510, 141, 562, [
      [0, "#53524c"], [0.35, "#35332c"], [0.5, "#1c2021"], [1, "#112125"],
    ]));
    polygon(painter, [[-12, 514], [132, 502], [165, 525], [-12, 541]], linear(painter, 35, 516, 157, 528, [
      [0, "#292e31"], [0.55, "#3f3e37"], [1, "#292b29"],
    ]));
    line(painter, [[-12, 514.5], [132, 502.5], [165, 525.5], [-12, 541.5]], "rgba(175,170,150,0.26)", 0.9);
    line(painter, [[-12, 559.5], [163, 544.5]], "rgba(90,125,137,0.24)", 1.05);
    screw(painter, 134, 515, 3.6, 0.87);
    screw(painter, 25, 525, 3.2, 1.1);
    line(painter, [[63, 535], [97, 532]], "#141716", 4);
    line(painter, [[68, 535], [87, 533.2]], "#a5824e", 1.4);
    bloom(painter, 76, 534, 35, 10, "215,143,67", 0.23, -0.09);
  }

  function drawBackground(painter) {
    painter.fillStyle = linear(painter, 285, 0, 615, height, [
      [0, "#0a0e13"], [0.24, "#131c24"], [0.73, "#1b262d"], [1, "#090f16"],
    ]);
    painter.fillRect(0, 0, width, height);
    bloom(painter, 1220, 293, 495, 367, "82,149,175", 0.26, -0.35);
    bloom(painter, 1321, 115, 364, 163, "96,163,185", 0.27, -0.27);
    bloom(painter, 394, 522, 429, 274, "142,102,75", 0.17, -0.33);
    bloom(painter, 41, 153, 596, 333, "1,4,8", 0.72);
    const horizon = linear(painter, 0, 155, 0, 231, [
      [0, "rgba(10,16,23,0)"], [0.76, "rgba(0,4,8,0.35)"], [0.78, "rgba(111,135,142,0.19)"], [1, "rgba(111,135,142,0)"],
    ]);
    painter.fillStyle = horizon;
    painter.fillRect(0, 155, width, 76);
    polygon(painter, [[1174, 152], [1445, 108], [1599, 129], [1599, 174]], linear(painter, 1348, 107, 1364, 179, [
      [0, "rgba(104,147,164,0.09)"], [0.55, "rgba(104,147,164,0.025)"], [1, "rgba(104,147,164,0)"],
    ]));
    line(painter, [[1194, 147], [1451, 105], [1599, 125]], "rgba(138,173,181,0.2)");
    line(painter, [[1393, 146], [1458, 133], [1599, 142]], "rgba(74,110,128,0.29)");
    line(painter, [[1497, 90], [1577, 97], [1600, 107]], "rgba(92,134,153,0.17)", 1.5);
    bloom(painter, 1453, 106, 170, 63, "93,158,181", 0.19, -0.1);
    bloom(painter, 1467, 112, 94, 6, "155,210,231", 0.17);

    polygon(painter, [[0, 599], [1600, 548], [1600, 900], [0, 900]], linear(painter, 0, 554, 0, 900, [
      [0, "rgba(29,39,43,0)"], [0.4, "rgba(9,14,20,0.43)"], [1, "rgba(5,9,13,0.72)"],
    ]));
    bloom(painter, 756, 731, 794, 88, "79,126,137", 0.14, -0.023);
    bloom(painter, 1417, 604, 243, 78, "39,95,108", 0.25, -0.28);
    const tableGrain = linear(painter, 0, 352, 0, 752, [
      [0, "rgba(146,172,177,0)"], [0.76, "rgba(146,172,177,0.14)"], [1, "rgba(146,172,177,0.03)"],
    ]);
    let seed = 63;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 200; i += 1) {
      const x = next() * 1610 - 10;
      const y = 275 + next() * 466;
      const length = 3 + next() ** 4 * 166;
      line(painter, [[x, y], [x + length, y - length * 0.042]], tableGrain, 0.45 + next() * 0.45);
    }
    line(painter, [[0, 598], [319, 566]], "rgba(126,152,158,0.19)", 0.95);
    line(painter, [[0, 607], [274, 579]], "rgba(8,13,15,0.63)", 1.9);
    line(painter, [[1279, 584], [1600, 534]], "rgba(124,154,164,0.26)", 0.85);
    line(painter, [[1305, 593], [1600, 544]], "rgba(10,15,18,0.72)", 2.1);
    painter.save();
    painter.translate(1501, 481);
    painter.rotate(-0.21);
    painter.fillStyle = "rgba(44,63,73,0.55)";
    painter.fillRect(-55, -7, 170, 14);
    line(painter, [[-55, -7], [115, -7]], "rgba(137,161,162,0.4)");
    line(painter, [[-55, 7], [115, 7]], "rgba(6,11,16,0.82)", 2);
    for (let i = 0; i < 20; i += 1) {
      const x = -51 + 8.3 * i;
      line(painter, [[x, -4], [x, i % 5 === 0 ? 3 : -1]], "rgba(165,186,187,0.32)", 0.7);
    }
    painter.restore();

    drawRail(painter);
    drawGlass(painter);
    drawIsolationSwitch(painter);
    drawLensFixture(painter, 1465, 316, -0.29, 1.05);
    drawLensFixture(painter, 1407, 619, 0.17, 0.67);

    // Grain sits above the lighting and brushed metal so the surface reads as one material.
    for (let i = 0; i < 20400; i += 1) {
      const x = next() * width;
      const y = next() * height;
      const tint = next();
      painter.globalAlpha = 0.025 + next() * 0.067;
      painter.fillStyle = tint > 0.39 ? "#abb1ac" : "#020405";
      painter.fillRect(x, y, 0.7 + next() * 0.9, 0.7 + next() * 1.12);
    }
    painter.globalAlpha = 1;
    bloom(painter, -45, 579, 453, 621, "3,5,10", 0.29);
    bloom(painter, 1624, 772, 392, 427, "2,4,8", 0.52);
  }

  if (!drawOpticalStage.backdrop) {
    const backdrop = typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(width, height)
      : Object.assign(document.createElement("canvas"), { width, height });
    drawBackground(backdrop.getContext("2d"));
    drawOpticalStage.backdrop = backdrop;
  }

  ctx.save();
  ctx.drawImage(drawOpticalStage.backdrop, 0, 0);
  ctx.globalCompositeOperation = "screen";
  const flicker = 0.92 + 0.08 * Math.sin(time / 1260);
  bloom(ctx, 1488, 292, 47, 22, "100,186,217", 0.16 * flicker, -0.29);
  bloom(ctx, 1428, 616, 45, 14, "123,198,212", (0.08 + energy * 0.15) * flicker, 0.17);
  bloom(ctx, 1269, 666, 217, 19, lightColor, 0.04 + energy * 0.072 + success * 0.074, 0.016);
  bloom(ctx, 1076, 230, 282, 14, lightColor, (0.052 + energy * 0.04) * flicker);
  bloom(ctx, 1203, 749, 258, 64, lightColor, energy * 0.06 + success * 0.047, -0.105);
  ctx.restore();
}
