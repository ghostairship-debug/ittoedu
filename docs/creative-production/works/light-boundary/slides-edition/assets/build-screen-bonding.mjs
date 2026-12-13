import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const browser = await chromium.launch({ executablePath: process.env.GUOLING_CHROMIUM_PATH
  ?? path.join(process.env.LOCALAPPDATA, 'ms-playwright/chromium-1234/chrome-win64/chrome.exe') });

try {
  const page = await browser.newPage();
  const png = await page.evaluate(() => {
    const width = 1440;
    const height = 430;
    const canvas = document.createElement('canvas');
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);

    function fill(x, y, w, h, color) {
      ctx.fillStyle = color;
      ctx.fillRect(x, y, w, h);
    }

    function ramp(x, y, dx, dy, stops) {
      const gradient = ctx.createLinearGradient(x, y, x + dx, y + dy);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function line(points, color, thickness) {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for (const point of points.slice(1)) ctx.lineTo(...point);
      ctx.strokeStyle = color;
      ctx.lineWidth = thickness;
      ctx.stroke();
    }

    function plate(x, y, w, h, material, edge) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 6);
      ctx.fillStyle = material;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = edge;
      ctx.stroke();
    }

    function ray(points, color, glow, showArrow = true) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = glow;
      ctx.shadowBlur = 16;
      line(points, color, 2);
      ctx.shadowBlur = 0;
      if (showArrow) {
        const [endX, endY] = points.at(-1);
        const [beforeX, beforeY] = points.at(-2);
        const angle = Math.atan2(endY - beforeY, endX - beforeX);
        ctx.translate(endX, endY);
        ctx.rotate(angle);
        line([[-8, -3], [0, 0], [-8, 3]], color, 1.5);
      }
      ctx.restore();
    }

    function light(x, y, radius, color) {
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, '#00000000');
      fill(x - radius, y - radius, radius * 2, radius * 2, gradient);
    }

    fill(0, 0, width, height, ramp(0, 0, width, height, [[0, '#0d2026'], [.5, '#070e13'], [1, '#152824']]));

    function pane(left, bonded) {
      ctx.save();
      ctx.translate(left, 9);
      const panel = 668;
      const slabX = 55;
      const slabW = 558;
      const coverTop = 140;
      const coverBottom = 185;
      const displayTop = 248;
      ctx.beginPath();
      ctx.roundRect(0, 5, panel, 401, 18);
      ctx.clip();
      fill(0, 0, panel, 410, ramp(0, 0, 490, 410, [[0, '#141e26'], [.47, '#09121a'], [1, '#152925']]));
      light(190, 93, 260, '#72543e35');
      light(413, 277, 276, '#437c6758');

      for (let index = 32; index < panel - 30; index += 28) {
        line([[index, 25], [index, 383]], '#c2e8dd07', 1);
      }
      for (let index = 49; index < 385; index += 28) {
        line([[30, index], [panel - 30, index]], '#c2e8dd07', 1);
      }

      const darkGlass = ramp(0, coverTop, 32, coverBottom - coverTop,
        [[0, '#a1dae55c'], [.075, '#a6e3df60'], [.26, '#35606f75'], [.82, '#142e3a7d'], [1, '#527d8a9d']]);
      plate(slabX, coverTop, slabW, coverBottom - coverTop, darkGlass, '#93ced1ac');
      line([[slabX + 8, coverTop + 3], [slabX + slabW - 10, coverTop + 3]],
        ramp(slabX, 0, slabW, 0, [[0, '#d8f5f362'], [.39, '#a1dcdb99'], [.68, '#d3f8f6df'], [1, '#bedfe837']]), 2);
      ctx.beginPath();
      ctx.moveTo(112, coverBottom - 5);
      ctx.lineTo(343, coverTop + 5);
      ctx.lineTo(420, coverTop + 5);
      ctx.lineTo(189, coverBottom - 5);
      ctx.fillStyle = ramp(145, 0, 240, 0, [[0, '#c5f3fb06'], [.65, '#8bcdd920'], [1, '#d7f2ff08']]);
      ctx.fill();

      if (bonded) {
        fill(slabX + 1, coverBottom + 1, slabW - 2, displayTop - coverBottom - 1,
          ramp(0, coverBottom, 24, displayTop - coverBottom, [[0, '#b4bf806b'], [.35, '#75956a6d'], [1, '#2f634482']]));
        line([[slabX + 5, coverBottom + 1], [slabX + slabW - 6, coverBottom + 1]], '#becf9c79', 1.4);
        line([[slabX + 5, displayTop - 1], [slabX + slabW - 6, displayTop - 1]], '#92cf98ac', 1.4);
      } else {
        fill(slabX + 2, coverBottom + 1, slabW - 4, displayTop - coverBottom - 1,
          ramp(0, coverBottom, 0, displayTop - coverBottom, [[0, '#081417d9'], [.54, '#060c13b3'], [1, '#13241c7d']]));
        for (const [x, y] of [[74, coverBottom + 1], [574, coverBottom + 1]]) {
          plate(x, y, 18, displayTop - coverBottom - 1,
            ramp(x, y, 18, 0, [[0, '#26323c'], [.5, '#44535e'], [1, '#222c37']]), '#5d72774d');
        }
      }

      plate(slabX, displayTop, slabW, 73,
        ramp(0, displayTop, 34, 73, [[0, '#728f8b'], [.05, '#355e5f'], [.24, '#1d3541'], [.68, '#131e2c'], [1, '#24322d']]), '#91b2a168');
      fill(slabX + 5, displayTop + 10, slabW - 10, 10,
        ramp(slabX, 0, slabW, 0, [[0, '#606e41'], [.18, '#82ba83'], [.53, '#5da7ac'], [.84, '#7b9db8'], [1, '#5b8c78']]));
      for (let x = slabX + 7; x < slabX + slabW - 7; x += 6) fill(x, displayTop + 11, 1, 7, '#e0eee34c');
      line([[slabX + 8, displayTop + 25], [slabX + slabW - 8, displayTop + 25]], '#b2bfd74c', 1);
      line([[slabX + 8, displayTop + 55], [slabX + slabW - 8, displayTop + 55]], '#375750bb', 1);

      const sine = Math.sin(Math.PI * 35 / 180);
      const slope = (index) => Math.tan(Math.asin(sine / index));
      const airSlope = slope(1);
      const glassSlope = slope(1.5);
      const gapSlope = slope(bonded ? 1.48 : 1);
      const incident = [196, 48];
      const outer = [incident[0] + (coverTop - incident[1]) * airSlope, coverTop];
      const inner = [outer[0] + (coverBottom - coverTop) * glassSlope, coverBottom];
      const panelPoint = [inner[0] + (displayTop - coverBottom) * gapSlope, displayTop];
      const surfaceReflection = [outer[0] + (coverTop - 61) * airSlope, 61];
      const coverReflection = [inner[0] + (coverBottom - coverTop) * glassSlope, coverTop];
      const panelReturn = [panelPoint[0] + (displayTop - coverBottom) * gapSlope, coverBottom];
      const panelExit = [panelReturn[0] + (coverBottom - coverTop) * glassSlope, coverTop];

      ray([incident, outer], '#f3c588', '#f9a352b0');
      ray([outer, surfaceReflection], '#e9a85fcf', '#f9a35266');
      ray([outer, inner, panelPoint], '#ffd39c9c', '#f9a35270');
      ray([inner, coverReflection, [coverReflection[0] + (coverTop - 83) * airSlope, 83]],
        bonded ? '#d789572d' : '#e5a86da5', '#eaa56469', !bonded);
      ray([panelPoint, panelReturn, panelExit, [panelExit[0] + (coverTop - 97) * airSlope, 97]],
        bonded ? '#d7895725' : '#e5a86d87', '#eaa56445', !bonded);

      const source = [179, displayTop + 10];
      const release = [160, coverBottom];
      const exit = [145, coverTop];
      ray([source, release, exit, [107, 55]], bonded ? '#a6f6d1f5' : '#a6f6d18a', '#77f2c5a0');
      light(outer[0], outer[1], 11, '#ffddb06e');
      light(source[0], source[1], 11, '#b6fcda9e');
      if (!bonded) light(inner[0], inner[1], 9, '#ffe3a850');
      ctx.restore();

      ctx.save();
      ctx.translate(left, 9);
      ctx.beginPath();
      ctx.roundRect(0, 5, panel, 401, 18);
      ctx.strokeStyle = '#91bbb156';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    pane(28, false);
    pane(744, true);
    return canvas.toDataURL('image/png').split(',')[1];
  });

  await sharp(Buffer.from(png, 'base64')).resize(1440, 430)
    .webp({ quality: 91 }).toFile(path.join(import.meta.dirname, 'screen-bonding.webp'));
} finally {
  await browser.close();
}
