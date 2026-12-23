(function drawTable(tableId, readingId, category, value, skip) {
  const figure = document.currentScript.parentElement
  const chart = figure.querySelector('div')
  const output = figure.querySelector('output')
  const table = document.getElementById(tableId)
  const text = (node) => (node?.textContent || '').trim()
  function render() {
    const rows = Array.from(table?.rows || []).filter(row => row.parentElement.tagName !== 'TFOOT').slice(skip)
    const points = []
    function fail(message) {
      chart.textContent = message
      output.textContent = '—'
    }
    if (!rows.length) return fail('未找到原表数据')
    for (const row of rows) {
      const cell = row.cells[value]
      const label = text(row.cells[category])
      const raw = text(cell)
      const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([%％]?)$/i.exec(raw)
      const number = Number(match?.[1])
      const percent = !!match?.[2]
      if (!Number.isFinite(number) || (points.length && percent !== points[0].percent)
          || !row.cells[category] || Array.from(row.cells).some(c => c.colSpan !== 1 || c.rowSpan !== 1))
        return fail('请检查原表第 ' + (row.rowIndex + 1) + ' 行的数值、单位和合并单元格')
      points.push({ label, raw, number, percent, origin: cell.id, selected: cell.id === readingId })
    }
    const selected = points.find(p => p.selected)
    output.textContent = selected ? selected.label + '  ' + selected.raw : '请重新指定读数'
    const min = points.reduce((n, p) => Math.min(n, p.number), 0)
    const max = points.reduce((n, p) => Math.max(n, p.number), points[0].percent ? 100 : 0) || (min < 0 ? 0 : 1)
    const range = max - min
    function node(tag, style, content) {
      const el = document.createElement(tag)
      el.style.cssText = style
      if (content) el.textContent = content
      return el
    }
    chart.replaceChildren()
    for (const p of points) {
      const meter = node('span', 'position:relative;display:block;height:.68em;border-radius:.2em;background:rgba(128,128,128,.16)')
      meter.setAttribute('role', 'meter')
      meter.setAttribute('aria-label', p.label)
      meter.setAttribute('aria-valuenow', p.number)
      meter.setAttribute('aria-valuetext', p.raw)
      meter.setAttribute('aria-valuemin', min)
      meter.setAttribute('aria-valuemax', max)
      const bar = node('span', 'position:absolute;inset-block:0;border-radius:inherit')
      bar.style.background = p.selected ? 'var(--trial-accent,#07856e)' : 'var(--trial-color,#5383cc)'
      bar.style.left = (Math.min(0, p.number) - min) / range * 100 + '%'
      bar.style.width = Math.abs(p.number) / range * 100 + '%'
      meter.append(bar)
      const label = node('span', 'overflow-wrap:anywhere', p.label)
      const reading = node('span', 'text-align:right;font-variant-numeric:tabular-nums', p.raw)
      if (p.origin) for (const el of [label, meter, reading]) el.setAttribute('aria-describedby', p.origin)
      chart.append(label, meter, reading)
    }
  }
  render()
  if (table) new MutationObserver(render).observe(table, { subtree: true, childList: true, characterData: true })
})
