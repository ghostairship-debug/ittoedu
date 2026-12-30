const css = `
.packs{width:100%;height:100%;min-height:0;min-width:0;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;gap:7px;container-type:inline-size;padding:clamp(6px,1.6vw,12px);background:#fff7df;color:#322e3c;border:2px solid #39303d;border-radius:25px;font-weight:bold;isolation:isolate}
.packs .pk-count,.packs .pk-tools{display:flex;align-items:center;justify-content:space-around;gap:4px;font-size:clamp(12px,4.1cqw,22px);line-height:1.3;font-weight:800;white-space:nowrap}
.packs .pk-count b,.packs .pk-tools b{font-size:1.4em;font-variant-numeric:tabular-nums}
.packs .pk-count span:nth-child(2) b{color:#017b70}
.packs .pk-count span:last-child b{color:#bc3453}
.packs .pk-tools{justify-content:center;gap:clamp(6px,4cqw,28px);padding-bottom:3px}
.packs .pk-tools span{min-width:3.4em;text-align:center}
.packs .pk-tools button{appearance:none;display:block;width:auto;height:auto;margin:0;min-height:42px;padding:.48em clamp(6px,3.4cqw,28px);border:2px solid #39303d;border-radius:30px;background:#fffef4;color:#342b39;font:inherit;font-size:clamp(14px,4.8cqw,22px);box-shadow:0 3px #39303d;cursor:pointer;touch-action:manipulation}
.packs .pk-tools button:last-child{background:#ffbc38}
.packs .pk-tools button:disabled{opacity:.5;cursor:default}
.packs .pk-tools button:active:enabled{transform:translateY(3px);box-shadow:none}
.packs .pk-tools button:focus-visible{outline:3px solid #04786c;outline-offset:2px}
.packs .pk-field{display:block;width:100%;height:100%;max-height:none;min-height:0;min-width:0;overflow:visible}

@container (max-width:290px){
  .packs .pk-count{flex-wrap:wrap}
  .packs .pk-tools{gap:4px}
  .packs .pk-tools button{padding-inline:6px}
}
`

const script = `
;(() => {
  document.querySelectorAll('.packs[data-total][data-size]').forEach(root => {
    const field = root.querySelector('.pk-field')
    const [boxes, people] = field.children
    if (people.childElementCount) return
    const total = Number(root.dataset.total)
    const size = Number(root.dataset.size)
    const [minus, plus] = root.querySelectorAll('.pk-tools button')
    const [, left, free, count] = root.querySelectorAll('b')
    const ink = '#372b39'
    const colors = ['#ffb43c', '#4ed4bd', '#ff8293', '#90beff', '#d09cf5', '#b9da5a']
    let groups = 0, last = [], frame = 0
    people.innerHTML = Array.from({length:total}, (_, i) => {
      const fur = colors[(i * 5 + 3) % colors.length], kind = i % 3
      const ears = [
        '<path d="M-17 -6L-16 -19Q-15 -22 -5 -13M17 -6L16 -19Q15 -22 5 -13"/>',
        '<circle cx="-13" cy="-11" r="6"/><circle cx="13" cy="-11" r="6"/>',
        '<path d="M-5 -13Q-12 -24 0 -17Q9 -24 5 -12"/>'
      ][kind]
      const eyes = i % 4 === 1
        ? '<path d="M-10 1q3 -6 6 0M4 1q3 -6 6 0" fill="none" stroke-width="2.2"/>'
        : '<ellipse cx="-7" cy="0" rx="1.9" ry="2.8"/><ellipse cx="7" cy="0" rx="1.9" ry="2.8"/>'
      const mouth = kind === 2
        ? '<path d="M-5 5Q0 1 5 5L0 10Z" fill="#ffae27"/>'
        : '<path d="M-2 4H2L0 6Z" fill="' + ink + '"/><path d="M-4 8Q0 12 4 8" fill="none"/>'
      return '<g fill="' + fur + '" stroke="' + ink + '" stroke-width="1.65" stroke-linejoin="round" stroke-linecap="round">' +
        ears + '<ellipse cy="1" rx="18" ry="16"/><path d="M-11 -8q3 -3 8 -3" stroke="white" opacity=".76" fill="none"/>' +
        '<g stroke="none" fill="#fff5dc"><ellipse cy="7" rx="10" ry="8"/>' +
        '<g fill="#f16469"><ellipse cx="-12" cy="5" rx="3.2" ry="2"/><ellipse cx="12" cy="5" rx="3.2" ry="2"/></g></g>' +
        '<g fill="' + ink + '" stroke-width="0">' + eyes + '</g>' + mouth + '</g>'
    }).join('')
    // Use the same centered row layout for the waiting area and each group.
    function layout(amount, w, h) {
      let best = {d:0}
      for (let cols = 1; cols <= amount; cols++) {
        const rows = Math.ceil(amount / cols)
        const d = Math.min(w / cols, h / rows, 86)
        if (d >= best.d) best = {d, cols, rows}
      }
      return best
    }

    function point({cols, rows, d}, i, amount, x, y) {
      const row = Math.floor(i / cols)
      const len = Math.min(cols, amount - row * cols)
      return [x + (i % cols - (len - 1) / 2) * d, y + (row - (rows - 1) / 2) * d, d]
    }

    function draw(jump) {
      if (!field.clientWidth || !field.clientHeight) return
      const scale = Math.max(1, 280 / field.clientWidth, 184 / field.clientHeight)
      const w = field.clientWidth * scale, h = field.clientHeight * scale
      field.setAttribute('viewBox', '0 0 ' + w + ' ' + h)
      const used = Math.min(groups * size, total), rest = total - used
      const top = !groups ? h : rest ? h * (.21 + .3 * rest / total) : 0
      const targets = []
      let art = ''
      if (rest) {
        const pool = layout(rest, w - 14, top - 10)
        art = '<rect x="2" y="2" width="' + (w-4) + '" height="' + (top-4) + '" rx="18" fill="#fffdf4" stroke="#be9768" stroke-width="1.6" stroke-dasharray="5 6"/>'
        for (let i = 0; i < rest; i++) targets[i+used] = point(pool, i, rest, w/2, top/2)
      }

      // Pick the grid that keeps the faces largest, allowing short rows at the bottom.
      const dense = groups > 8 && w * (h - top) / groups < 7000
      const badge = dense ? .76 : 1
      let grid
      for (let cols = 1; cols <= groups; cols++) {
        const rows = Math.ceil(groups / cols)
        const bw = Math.min(w / cols, 236), bh = Math.min((h - top) / rows, 212)
        if (bw < 30 * badge || bh < 32 * badge) continue
        const inner = layout(size, bw - 16 * badge, bh - 30 * badge)
        if (!grid || inner.d > grid.inner.d) grid = {cols, rows, bw, bh, inner}
      }
      for (let j = 0; j < groups; j++) {
        const {cols, rows, bw, bh, inner} = grid, row = Math.floor(j / cols)
        const len = Math.min(cols, groups - row * cols)
        const x = w / 2 + (j % cols - (len - 1) / 2) * bw
        const y = top + (h - top - rows * bh) / 2 + row * bh
        const color = colors[j % colors.length]
        const width = bw / badge, height = bh / badge
        art += '<g transform="translate(' + x + ' ' + y + ') scale(' + badge + ')">' +
          '<rect x="' + (4-width/2) + '" y="12" width="' + (width-8) + '" height="' + (height-16) + '" rx="14" fill="' + color + '" stroke="' + ink + '" stroke-width="1.8"/>' +
          '<rect x="' + (7-width/2) + '" y="15" width="' + (width-14) + '" height="' + (height-23) + '" rx="11" fill="#fff9ed" opacity=".64"/>' +
          '<rect x="-14" y="2" width="28" height="19" rx="9" fill="' + color + '" stroke="' + ink + '" stroke-width="1.5"/>' +
          '<text y="16" text-anchor="middle" fill="' + ink + '" font-size="13" font-weight="900">' + (j+1) + '</text></g>'
        for (let k = 0; k < size; k++) {
          const p = point(inner, k, size, x, y + bh/2 + 6 * badge), i = j * size + k
          if (i < total) targets[i] = p
          else art += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + p[2]*.37 + '" fill="#fffaf0" stroke="' + ink + '" stroke-width="1.5" stroke-dasharray="4 3"/>'
        }
      }
      boxes.innerHTML = art
      cancelAnimationFrame(frame)
      const start = performance.now(), from = last.slice()
      const motion = jump && from.length && !matchMedia('(prefers-reduced-motion: reduce)').matches
      function step(t) {
        let waiting = false
        targets.forEach((p, i) => {
          const a = from[i] || p
          const u = motion ? Math.min(1, Math.max(0, (t - start - i % size * 22) / 355)) : 1
          const f = u * u * (3 - 2 * u)
          const lift = Math.sin(u * Math.PI) * Math.min(38, Math.abs(p[1] - a[1]) * .33)
          const [x, y, d] = last[i] = p.map((v, k) => a[k] + (v - a[k]) * f - (k === 1 ? lift : 0))
          people.children[i].setAttribute('transform', 'translate(' + x + ' ' + y + ') scale(' + d/42 + ')')
          if (u < 1) waiting = true
        })
        if (waiting) frame = requestAnimationFrame(step)
      }
      step(start)
    }
    function change(by) {
      groups += by
      count.textContent = groups
      left.textContent = Math.max(0, total - groups * size)
      free.textContent = Math.max(0, groups * size - total)
      minus.disabled = groups === 0
      plus.disabled = groups >= Math.ceil(total / size) + 1
      draw(true)
    }
    minus.onclick = () => change(-1)
    plus.onclick = () => change(1)
    new ResizeObserver(() => draw(false)).observe(field)
    draw(false)
  })
})();
`

export function groupSurface(group: { total: number; size: number; unit?: string }): {
  html: string
  css: string
  script: string
} {
  const { total, size } = group
  const unit = (group.unit || '个').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  const html = `<div class="packs" data-total="${total}" data-size="${size}">
    <div class="pk-count" aria-live="polite">
      <span>每组 <b>${size}</b>${unit}</span>
      <span>未分 <b>${total}</b>${unit}</span>
      <span>空位 <b>0</b>个</span>
    </div>
    <svg class="pk-field" aria-hidden="true"><g></g><g></g></svg>
    <div class="pk-tools">
      <button type="button" disabled>− 减一组</button>
      <span aria-live="polite"><b>0</b> 组</span>
      <button type="button">＋ 加一组</button>
    </div>
  </div>`
  return { html, css, script }
}
