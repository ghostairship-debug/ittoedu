const splitterDesign = Object.freeze({
  x: 1409, y: 443, startAngle: -36, minAngle: -85, maxAngle: 15,
  halfLength: 54, handleDistance: 78,
  horizontalSensor: Object.freeze({ x: 1468, y: 443, radius: 49 }),
  verticalSensor: Object.freeze({ x: 1417, y: 267, radius: 37 }),
});

const splitterSign = orientation => orientation === -1 ? -1 : 1;
const splitterFrame = Object.freeze({ left: 1300, right: 1568, top: 184, bottom: 704 });
const splitterThreshold = .21;

function splitterTilt(tilt) {
  return Math.max(splitterDesign.minAngle, Math.min(splitterDesign.maxAngle,
    Number.isFinite(tilt) ? tilt : splitterDesign.startAngle));
}

function splitterAxis(tilt, orientation) {
  const angle = splitterTilt(tilt) * Math.PI / 180;
  return { x: Math.cos(angle), y: Math.sin(angle) * splitterSign(orientation) };
}

function splitterHandle(tilt, orientation = 1) {
  const axis = splitterAxis(tilt, orientation);
  const { x, y, handleDistance } = splitterDesign;
  return { x: x - axis.x * handleDistance, y: y - axis.y * handleDistance };
}

function splitterAngle(x, y, orientation = 1) {
  const heading = Math.atan2((splitterDesign.y - y) * splitterSign(orientation), splitterDesign.x - x);
  return splitterTilt(heading * 180 / Math.PI);
}

function splitterSensorTargets(orientation) {
  const { horizontalSensor, verticalSensor, y: axisY } = splitterDesign;
  return {
    a: horizontalSensor,
    b: { ...verticalSensor, y: axisY + (verticalSensor.y - axisY) * splitterSign(orientation) },
  };
}

function splitterCross(a, b) {
  return a.x * b.y - a.y * b.x;
}

function splitterRay(start, end, power) {
  return { x1: start.x, y1: start.y, x2: end.x, y2: end.y, power, kind: 'output' };
}

function splitterBoundaryDistance(start, direction) {
  const { left, right, top, bottom } = splitterFrame;
  const tx = Math.abs(direction.x) < 1e-7 ? Infinity
    : ((direction.x > 0 ? right : left) - start.x) / direction.x;
  const ty = Math.abs(direction.y) < 1e-7 ? Infinity
    : ((direction.y > 0 ? bottom : top) - start.y) / direction.y;
  return Math.max(0, Math.min(tx, ty));
}

function splitterProjection(start, direction, target, axis, power) {
  const crossAxis = axis === 'x' ? 'y' : 'x';
  const maxDistance = splitterBoundaryDistance(start, direction);
  const distance = (target[axis] - start[axis]) / direction[axis];
  const projected = Number.isFinite(distance) && distance >= 0 && distance <= maxDistance;
  const offset = projected ? start[crossAxis] + distance * direction[crossAxis] - target[crossAxis] : null;
  const hit = projected && Math.abs(offset) <= target.radius && power >= splitterThreshold;
  const finish = hit ? distance : maxDistance;
  return {
    sensor: {
      x: !projected ? null : axis === 'x' ? target.x : target.x + offset,
      y: !projected ? null : axis === 'y' ? target.y : target.y + offset,
      power, hit, misalignment: offset,
    },
    ray: splitterRay(start, { x: start.x + finish * direction.x, y: start.y + finish * direction.y }, power),
  };
}

function traceSplitter(trace, tilt, orientation = 1) {
  const targets = splitterSensorTargets(orientation);
  const empty = { x: null, y: null, hit: false, power: 0, misalignment: null };
  const solution = {
    rays: [], outputRay: null, paths: { a: null, b: null },
    sensors: { a: { ...empty }, b: { ...empty } }, targets, impact: null,
    orientation: splitterSign(orientation), intercepted: false, both: false,
    guided: Boolean(trace.receiver?.bounces),
  };
  const branch = trace.receiver?.branch;
  if (!branch || branch.power < .016) return solution;

  const start = { x: branch.x1, y: branch.y1 };
  const delta = { x: branch.x2 - branch.x1, y: branch.y2 - branch.y1 };
  const length = Math.hypot(delta.x, delta.y);
  if (!length) return solution;
  const direction = { x: delta.x / length, y: delta.y / length };
  const axis = splitterAxis(tilt, orientation);
  const determinant = splitterCross(direction, axis);
  const center = { x: splitterDesign.x - start.x, y: splitterDesign.y - start.y };
  const distance = splitterCross(center, axis) / determinant;
  const slide = splitterCross(center, direction) / determinant;
  const x = start.x + distance * direction.x;
  const y = start.y + distance * direction.y;
  const valid = Math.abs(determinant) >= .012 && distance > 0 && Math.abs(slide) <= splitterDesign.halfLength
    && x < targets.a.x && distance < splitterBoundaryDistance(start, direction);

  if (!valid) {
    const bypass = splitterProjection(start, direction, targets.a, 'x', branch.power);
    solution.outputRay = bypass.ray;
    solution.sensors.a = bypass.sensor;
    solution.rays.push(bypass.ray);
    return solution;
  }

  const impact = { x, y, power: branch.power };
  const tangential = direction.x * axis.x + direction.y * axis.y;
  const reflected = { x: 2 * tangential * axis.x - direction.x, y: 2 * tangential * axis.y - direction.y };
  const power = branch.power / 2;
  const a = splitterProjection(impact, direction, targets.a, 'x', power);
  const b = splitterProjection(impact, reflected, targets.b, 'y', power);
  solution.impact = impact;
  solution.intercepted = true;
  solution.outputRay = splitterRay(start, impact, branch.power);
  solution.paths = { a: a.ray, b: b.ray };
  solution.sensors = { a: a.sensor, b: b.sensor };
  solution.rays.push(solution.outputRay, a.ray, b.ray);
  solution.both = a.sensor.hit && b.sensor.hit && solution.guided;
  return solution;
}

const drawOpticalSplitter = (() => {
  const colors = { cyan: '124,245,230', amber: '255,197,115', violet: '190,151,255' };
  const rgba = (channels, alpha) => `rgba(${channels},${alpha})`;

  function line(ctx, x1, y1, x2, y2, color, width) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function glow(ctx, x, y, radius, tint, alpha) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, rgba(tint, alpha));
    gradient.addColorStop(.36, rgba(tint, alpha * .37));
    gradient.addColorStop(1, rgba(tint, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(x - radius, y - radius, 2 * radius, 2 * radius);
  }

  function round(ctx, x, y, width, height, radius, fill, outline) {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  function handle(ctx, tilt, orientation, time, tint, reduced) {
    const { x, y } = splitterDesign;
    const spot = splitterHandle(tilt, orientation);
    line(ctx, x, y, spot.x, spot.y, '#6c8995b5', 2);
    glow(ctx, spot.x, spot.y, 34, tint, reduced ? .24 : .23 + .055 * Math.sin(time * 2.6));
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, 13, 0, Math.PI * 2);
    ctx.fillStyle = '#18272c';
    ctx.fill();
    ctx.strokeStyle = rgba(tint, .86);
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(spot.x, spot.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = rgba(tint, .92);
    ctx.fill();
    ctx.font = '15px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#bfced2';
    ctx.textAlign = 'center';
    ctx.fillText('转动分光片', spot.x, spot.y + 31);
  }

  function plate(ctx, tilt, orientation, tint) {
    const { x, y, halfLength } = splitterDesign;
    const axis = splitterAxis(tilt, orientation);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(axis.y, axis.x));
    const glassFinish = ctx.createLinearGradient(0, -10, 0, 10);
    glassFinish.addColorStop(0, '#84afbdda');
    glassFinish.addColorStop(.18, '#526b8089');
    glassFinish.addColorStop(.62, '#263a4baf');
    glassFinish.addColorStop(1, '#9bc5c8bd');
    round(ctx, -halfLength - 3, -10, halfLength * 2 + 7, 20, 4, '#0d171d', '#627b88');
    round(ctx, -halfLength, -7, halfLength * 2, 14, 3, glassFinish, '#a1c2c4d1');
    line(ctx, -halfLength + 7, -5, halfLength - 8, -5, rgba(tint, .48), 1.1);
    line(ctx, -halfLength + 9, 4, halfLength - 13, 4, '#c3e5ef87', 1);
    round(ctx, -6, -7, 12, 14, 3, '#213148', '#98b2bf');
    ctx.restore();
  }

  function receiver(ctx, target, sensor, axis, label, tint, exposed) {
    const { x, y, radius } = target;
    const horizontal = axis === 'x';
    const emitter = sensor?.hit && sensor.power > 0;
    ctx.save();
    ctx.translate(x, y);
    if (!horizontal) ctx.rotate(Math.PI / 2);
    const metal = ctx.createLinearGradient(-13, 0, 17, 0);
    metal.addColorStop(0, '#10191e');
    metal.addColorStop(.36, '#637881');
    metal.addColorStop(.54, '#273944');
    metal.addColorStop(1, '#112129');
    round(ctx, -15, -radius - 11, 34, radius * 2 + 22, 7, metal, '#758b8e');
    round(ctx, -7, -radius, 14, radius * 2, 2, '#0e1b20', '#72959e');
    for (let y = -radius + 5; y < radius - 3; y += 10) {
      line(ctx, 10, y, 16, y, '#b2c0bc5e', 1);
    }
    if (emitter) {
      line(ctx, 0, -radius + 2, 0, radius - 2, rgba(tint, exposed ? .78 : .42), 4);
      const impact = horizontal ? sensor.y - y : x - sensor.x;
      glow(ctx, 0, impact, exposed ? 32 : 19, tint, exposed ? .84 : .59);
      line(ctx, -4, impact, 4, impact, '#effffd', exposed ? 3 : 2);
    }
    ctx.restore();
    ctx.save();
    ctx.font = '600 15px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = emitter ? rgba(tint, .96) : '#a5babf';
    if (horizontal) ctx.fillText(label, x + 32, y + 5);
    else ctx.fillText(label, x + radius + 24, y + 5);
    ctx.restore();
  }

  return function drawOpticalSplitter(ctx, state) {
    if (state.stage !== 3) return;
    const { solution, time = 0, reduced, receipts } = state;
    const orientation = solution?.orientation ?? state.orientation ?? 1;
    const tilt = splitterTilt(state.tilt);
    const tint = colors[state.hue] ?? colors.cyan;
    const targets = solution?.targets ?? splitterSensorTargets(orientation);
    ctx.save();
    const base = ctx.createLinearGradient(1325, 0, 1560, 0);
    base.addColorStop(0, '#07111600');
    base.addColorStop(.4, '#07111666');
    base.addColorStop(1, '#071116aa');
    round(ctx, 1320, 225, 245, 435, 19, base);
    const branch = solution?.paths.b;
    if (branch && !solution.sensors.b.hit) {
      const escape = ctx.createLinearGradient(branch.x1, branch.y1, branch.x2, branch.y2);
      escape.addColorStop(0, rgba(tint, .87));
      escape.addColorStop(.8, rgba(tint, .74));
      escape.addColorStop(1, rgba(tint, .18));
      line(ctx, branch.x1, branch.y1, branch.x2, branch.y2, escape, 2.25);
      const { x, y, misalignment } = solution.sensors.b;
      if (misalignment !== null) {
        const toward = Math.sign(targets.b.x - x);
        ctx.setLineDash([3, 5]);
        line(ctx, x, y, targets.b.x - toward * targets.b.radius, y, rgba(tint, .62), 1.3);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.strokeStyle = rgba(tint, .95);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }
    plate(ctx, tilt, orientation, tint);
    if (solution?.impact) {
      const { x, y, power } = solution.impact;
      glow(ctx, x, y, 27, tint, .24 * Math.sqrt(power));
      line(ctx, x - 2, y, x + 2, y, '#e7f6f9c7', 1.5);
    }
    receiver(ctx, targets.a, solution?.sensors.a, 'x', 'A', tint, Boolean(receipts?.a));
    receiver(ctx, targets.b, solution?.sensors.b, 'y', 'B', tint, Boolean(receipts?.b));
    handle(ctx, tilt, orientation, time, tint, reduced);
    ctx.restore();
  };
})();
