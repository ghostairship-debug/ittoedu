(function tableTrial(minimum, maximum, original, changes) {
  const group = document.currentScript.parentElement
  const input = group.querySelector('input[type=number]')
  const slider = group.querySelector('input[type=range]')
  const notice = group.querySelector('[role=status]')
  const title = group.closest('figure').querySelector('figcaption strong')
  const targets = changes.map(({ id, values, header }) => ({ cell: document.getElementById(id), values, header }))
  const link = group.querySelector('a[download]')
  const copy = link && document.createElement('textarea')
  let previous = original - minimum
  function update() {
    copy?.remove()
    const value = input.valueAsNumber
    if (!Number.isInteger(value) || value < minimum || value > maximum) {
      notice.textContent = '请输入 ' + minimum + ' 到 ' + maximum + ' 之间的整数。图表仍显示上次结果（输入值为 ' + (previous + minimum) + '）。'
      return
    }
    if (targets.some(({ cell, values }) => !cell?.isConnected || cell.textContent !== values[previous])) {
      notice.textContent = '表格已经修改，请根据新的 Excel 选区重新插入试算。'
      input.value = String(previous + minimum)
      if (slider) slider.value = input.value
      return
    }
    const next = value - minimum
    notice.textContent = value === original ? '' : '假设 ' + value + ' · 试算结果'
    for (const { cell, values, header } of targets) {
      if (values[next] === values[previous]) continue
      if (header && title.textContent === values[previous]) title.textContent = values[next]
      cell.textContent = values[next]
    }
    previous = next
    if (slider) {
      slider.value = input.value
      slider.setAttribute('aria-valuetext', (value === original ? '原值 ' : '假设 ') + value)
    }
    return true
  }
  input.addEventListener('input', update)
  slider?.addEventListener('input', () => {
    input.value = slider.value
    update()
  })
  group.querySelector('button').addEventListener('click', () => {
    input.value = String(original)
    update()
  })
  // A saved author example may differ from the workbook input. The original
  // table remains the basis for the same reader update and restore operation.
  if (slider || input.valueAsNumber !== original) update()
  if (!link) return
  copy.readOnly = true
  copy.setAttribute('aria-label', '本次试算结果')
  copy.style.cssText = 'box-sizing:border-box;flex:1 0 100%;max-width:100%;font:inherit;padding:.5em'
  link.addEventListener('click', event => {
    if (!update()) return event.preventDefault()
    const table = targets[0]?.cell.closest('table')
    const rows = table?.getClientRects().length && table.innerText.trim()
    if (!rows) {
      notice.textContent = '没有可见的试算结果。'
      return event.preventDefault()
    }
    const label = input.closest('label')?.innerText.trim() || '试算输入'
    const text = ['本次试算结果', '原值 ' + original, label + '　' + input.value, '', rows].join('\n')
    copy.value = text
    copy.rows = Math.min(10, text.split('\n').length)
    group.append(copy)
    if (document.baseURI.startsWith('courseware-preview:')) {
      event.preventDefault()
      notice.textContent = '可复制下方结果。导出网页后可直接下载。'
      copy.focus()
      copy.select()
      return
    }
    const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/plain;charset=utf-8' }))
    link.href = url
    setTimeout(() => {
      if (link.href === url) link.href = '#'
      URL.revokeObjectURL(url)
    }, 1000)
  })
})
