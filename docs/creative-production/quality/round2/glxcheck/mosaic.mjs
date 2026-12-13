import { play } from './offline.mjs'
const [file, mode] = process.argv.slice(2)
const option = 'button[data-option-id]'
const trial = letter => 'summary:has-text("试一试 ' + letter + '")'

await play(file, async ({ find, click, wait, key, record }) => {
  const choice = async (name, duplicate = false) => {
    await wait(480)
    const panels = []
    for (const n of duplicate ? [0, 4] : [0]) {
      const first = await find(option, n, true)
      if (!first) continue
      panels.push(await first.evaluate(el => {
        const panel = el.closest('.teaching-interaction')
        return { prompt: panel.querySelector('p')?.innerText, feedback: panel.querySelector('[role=status]')?.innerText,
          options: Array.from(panel.querySelectorAll('button[data-option-id]'), b => ({
            text: b.innerText, selected: b.getAttribute('aria-pressed') === 'true' })) }
      }))
    }
    await record(name, { panels })
    console.log(name, panels.map(p => [p.options.find(b => b.selected)?.text, p.feedback]))
    return panels.length
  }
  const details = async name => {
    await wait(440)
    const cards = []
    for (const label of 'ABC') {
      const title = await find(trial(label), 0, true)
      if (title) cards.push(await title.evaluate(el => {
        const d = el.closest('details')
        return { label: el.innerText, open: d.open, content: d.open ? d.innerText : '' }
      }))
    }
    await record(name, { cards })
    console.log(name, cards.map(x => x.open))
    return cards.length
  }
  await wait(1800)
  const count = await choice('1-entry', true)
  if (count) {
    await click(option, 3)
    await choice('1-equal', true)
    if (mode === 'edit') return
    await click(option, 0)
    await choice('1-A', true)
    if (count > 1) {
      await click(option, 5)
      await choice('1-second', true)
    }
  }
  const nav = async (text, forward = true) => {
    const selector = 'button:has-text("' + text + '")'
    if (await find(selector, 0, true)) await click(selector)
    else await key(forward ? 'ArrowRight' : 'ArrowLeft')
    await wait(650)
  }
  // 首页外层编组裁到了 400 高，底部的翻页键不在可见范围内。
  await key('ArrowRight')
  await wait(950)
  if (await details('2-entry')) {
    for (const label of 'ABC') {
      await click(trial(label))
      await details('2-' + label)
    }
    await click(trial('B'))
    await details('2-close-B')
  }
  await nav('前往第三站')
  if (await choice('3-entry')) {
    for (const [n, label] of [[0, 'A'], [1, 'B'], [2, 'C']]) {
      await click(option, n)
      await choice('3-' + label)
    }
  }
  await nav('回看第二站', false)
  await details('2-return')
  await nav('回看第一站', false)
  await choice('1-return', true)
})
