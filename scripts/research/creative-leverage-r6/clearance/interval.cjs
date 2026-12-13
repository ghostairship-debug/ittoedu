/**
 * Axis-aligned rectangles at design resolution, all boxes half-open [l,t,r,b].
 * The caller explicitly requests outside captions and a framed main label.
 * A negative distance means the outside requirement fails, not proof of overlap.
 */
const sides = ['left','above','right','below']
const sign = i => i < 2 ? -1 : 1
const opposite = i => (i + 2) % 4
const outside = (ink, box, i) => sign(i) * (ink[opposite(i)] - box[i])
const inside = (ink, box, i) => sign(i) * (box[i] - ink[i])

function interval(states, { clearance, original, textBox = 'ink' }) {
  const constraints = []
  for (const state of states) {
    const { anchor, viewport, border, labels } = state
    const box = anchor.frame
    sides.forEach((side, i) => {
      const inward = sign(i) * (border.frame[i] - border.inner[i])
      const outward = sign(i) * (border.outer[i] - border.frame[i])
      constraints.push({ state: state.phase, side, rule: 'main-inside',
        lower: inward + clearance - inside(anchor[textBox], box, i) })
      constraints.push({ state: state.phase, side, rule: 'page',
        upper: inside(box, viewport, i) - outward })
      for (const label of labels.filter(item => item.side === side)) {
        constraints.push({ state: state.phase, side, id: label.id, rule: 'caption-outside',
          upper: outside(label[textBox], box, i) - outward - clearance })
      }
    })
  }
  const min = Math.ceil(Math.max(0, ...constraints.map(c => c.lower ?? -Infinity)))
  const max = Math.floor(Math.min(...constraints.map(c => c.upper ?? Infinity)))
  const bounds = constraints.filter(c => c.lower > min - 1 || c.upper < max + 1)
  return { min, max, nearest: min <= max ? Math.max(min, Math.min(original, max)) : null, bounds }
}

module.exports = { sides, outside, interval }
