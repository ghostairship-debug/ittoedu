function trace(path, step, choose) {
  const len = path.getTotalLength()
  let out = ''
  for (let d = 0, i = 0; d <= len; d += step, i++) {
    const [id, size, angle = 0] = choose(i, d / len)
    if (!id) continue
    const p = path.getPointAtLength(d)
    const u = path.getPointAtLength(d - .5), v = path.getPointAtLength(d + .5)
    const a = Math.atan2(v.y - u.y, v.x - u.x) * 180 / Math.PI + angle
    out += `<use href="#${id}" transform="translate(${p.x} ${p.y}) rotate(${a}) scale(${size})"/>`
  }
  return out
}

function traceStage(path) {
  return trace(path, 44, (i, t) => [i === 5 ? 'dark' : 'lamp', .72 + .5 * t, i === 13 ? 12 : 0])
}

function traceDrift(path) {
  return trace(path, 18, (i, t) => [i === 4 ? null : 'limb',
    (1.15 - .88 * t) * (i === 11 ? 1.4 : 1), i === 11 ? -9 : 0])
}
