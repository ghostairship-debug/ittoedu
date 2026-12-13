const glass = Object.freeze({ x: 240, y: 230, w: 1060, h: 426, index: 1.5 });
const bench = Object.freeze({ width: 1600, height: 900, sourceX: 272, receiverX: 1450, receiverY: 443, receiverRadius: 42 });
const absorber = Object.freeze({ x: 758, top: 408, bottom: 478 });
const opticalLiquid = Object.freeze({ index: 1.47, depth: 73, width: 368 });
const air = 1;
const epsilon = 0.01;
const toDegrees = radians => radians * 180 / Math.PI;
const toRadians = degrees => degrees * Math.PI / 180;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function hitGlass(origin, direction) {
  const candidates = direction.x > 0 ? [['right', glass.x + glass.w, 1]] : [['left', glass.x, -1]];
  const horizontal = direction.y > 0 ? ['bottom', glass.y + glass.h, 1] : ['top', glass.y, -1];
  const [side, edge, normal] = candidates[0];
  const [edgeSide, boundary, normalY] = horizontal;
  const tx = Math.abs(direction.x) > 1e-9 ? (edge - origin.x) / direction.x : Infinity;
  const ty = Math.abs(direction.y) > 1e-9 ? (boundary - origin.y) / direction.y : Infinity;
  return tx <= ty ? { t: tx, side, n: { x: normal, y: 0 } } : { t: ty, side: edgeSide, n: { x: 0, y: normalY } };
}

function boundary(direction, normal, outside) {
  const cosine = clamp(direction.x * normal.x + direction.y * normal.y, 0, 1);
  const ratio = glass.index / outside;
  const sineSquared = ratio * ratio * (1 - cosine * cosine);
  const incidence = toDegrees(Math.acos(cosine));
  const critical = toDegrees(Math.asin(outside / glass.index));
  const reflected = { x: direction.x - 2 * cosine * normal.x, y: direction.y - 2 * cosine * normal.y };
  if (sineSquared >= 1 - 1e-10) return { incidence, critical, reflected, reflectance: 1, transmitted: null };

  const cosineOut = Math.sqrt(1 - sineSquared);
  const transmitted = {
    x: ratio * (direction.x - cosine * normal.x) + normal.x * cosineOut,
    y: ratio * (direction.y - cosine * normal.y) + normal.y * cosineOut,
  };
  const rs = (glass.index * cosine - outside * cosineOut) / (glass.index * cosine + outside * cosineOut);
  const rp = (outside * cosine - glass.index * cosineOut) / (outside * cosine + glass.index * cosineOut);
  return { incidence, critical, reflected, reflectance: (rs * rs + rp * rp) / 2, transmitted };
}

function traceOptics(angle, sourceY, stage, wet) {
  const directionAngle = toRadians(angle);
  let origin = { x: bench.sourceX, y: sourceY };
  let direction = { x: Math.cos(directionAngle), y: Math.sin(directionAngle) };
  let power = 1;
  const rays = [];
  const main = [];
  const events = [];
  const receiver = { power: 0, y: null, bounces: 0, branch: null };
  let first = null;
  let bounces = 0;
  let leakingPower = 0;

  function addRay(a, b, strength, kind) {
    const segment = { x1: a.x, y1: a.y, x2: b.x, y2: b.y, power: strength, kind };
    rays.push(segment);
    return segment;
  }

  for (let step = 0; step < 11 && power > .015; step++) {
    const impact = hitGlass(origin, direction);
    const intercept = (absorber.x - origin.x) / direction.x;
    const interceptY = origin.y + intercept * direction.y;
    if (stage > 0 && intercept > epsilon && intercept < impact.t && interceptY >= absorber.top && interceptY <= absorber.bottom) {
      const point = { x: absorber.x, y: interceptY };
      main.push(addRay(origin, point, power, 'glass'));
      events.push({ ...point, type: 'blocked', power });
      break;
    }
    const point = { x: origin.x + direction.x * impact.t, y: origin.y + direction.y * impact.t };
    main.push(addRay(origin, point, power, 'glass'));
    const wetFace = wet && impact.side === wet.side && point.x >= wet.left && point.x <= wet.right;
    const face = boundary(direction, impact.n, wetFace ? opticalLiquid.index : air);
    const longSide = impact.side === 'top' || impact.side === 'bottom';
    const event = { ...point, type: longSide ? face.transmitted ? 'split' : 'tir' : 'end', power,
      side: impact.side, angle: face.incidence, critical: face.critical, wet: Boolean(wetFace), normal: impact.n };
    if (longSide && !first) first = event;
    events.push(event);

    if (face.transmitted) {
      const exit = face.transmitted;
      const transmittedPower = power * (1 - face.reflectance);
      if (impact.side === 'right' && exit.x > 0) {
        const distance = (bench.receiverX - point.x) / exit.x;
        const y = point.y + exit.y * distance;
        const branch = addRay(point, { x: bench.receiverX, y }, transmittedPower, 'output');
        if (transmittedPower > receiver.power) Object.assign(receiver, { y, power: transmittedPower, bounces, branch });
      } else if (wetFace) {
        const towardSurface = wet.depth / Math.abs(exit.y);
        const towardSide = Math.abs(exit.x) > epsilon ? ((exit.x > 0 ? wet.right : wet.left) - point.x) / exit.x : Infinity;
        const distance = Math.min(towardSurface, towardSide);
        addRay(point, { x: point.x + exit.x * distance, y: point.y + exit.y * distance }, transmittedPower, 'water');
        leakingPower += transmittedPower;
      } else if (transmittedPower > .004) {
        const length = longSide ? 340 : 195;
        addRay(point, { x: point.x + exit.x * length, y: point.y + exit.y * length }, transmittedPower, 'escape');
        if (longSide) leakingPower += transmittedPower;
      }
    }
    if (longSide && !face.transmitted) bounces++;
    direction = face.reflected;
    power *= face.reflectance;
    origin = { x: point.x + direction.x * epsilon, y: point.y + direction.y * epsilon };
  }

  const aligned = receiver.y !== null && Math.abs(receiver.y - bench.receiverY) <= bench.receiverRadius;
  return { rays, main, events, first, receiver, leakingPower, bounces, aligned,
    ready: aligned && receiver.power >= .4 && receiver.bounces >= 1 };
}
