function along(path, { brush, step, size: [a, b] = [1, 1], at = {} }) {
  if (!(step > 0)) throw new RangeError('step must be positive')
  const length = path.getTotalLength()
  let out = ''
  for (let i = 0; i * step <= length && length; i++) {
    if (at[i] === null) continue
    const { use = brush, turn = 0, k = 1 } = at[i] || {}
    const d = i * step
    const p = path.getPointAtLength(d)
    const u = path.getPointAtLength(d - .5)
    const v = path.getPointAtLength(d + .5)
    const angle = Math.atan2(v.y - u.y, v.x - u.x) * 180 / Math.PI + turn
    const scale = (a + (b - a) * d / length) * k
    out += `<use href="#${use}" transform="translate(${p.x} ${p.y}) rotate(${angle}) scale(${scale})"/>`
  }
  return out
}
