function loopStage(path) {
  const len = path.getTotalLength()
  let out = ''
  for (let d = 0, i = 0; d <= len; d += 44, i++) {
    const p = path.getPointAtLength(d)
    const u = path.getPointAtLength(d - .5), v = path.getPointAtLength(d + .5)
    const angle = Math.atan2(v.y - u.y, v.x - u.x) * 180 / Math.PI + (i === 13 ? 12 : 0)
    out += `<use href="#${i === 5 ? 'dark' : 'lamp'}" transform="translate(${p.x} ${p.y}) rotate(${angle}) scale(${.72 + .5 * d / len})"/>`
  }
  return out
}

function loopDrift(path) {
  const len = path.getTotalLength()
  let out = ''
  for (let d = 0, i = 0; d <= len; d += 18, i++) {
    if (i === 4) continue
    const p = path.getPointAtLength(d)
    const u = path.getPointAtLength(d - .5), v = path.getPointAtLength(d + .5)
    const angle = Math.atan2(v.y - u.y, v.x - u.x) * 180 / Math.PI - (i === 11 ? 9 : 0)
    const size = (1.15 - .88 * d / len) * (i === 11 ? 1.4 : 1)
    out += `<use href="#limb" transform="translate(${p.x} ${p.y}) rotate(${angle}) scale(${size})"/>`
  }
  return out
}
