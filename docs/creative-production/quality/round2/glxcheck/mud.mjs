import { play } from './offline.mjs'
const [file, mode] = process.argv.slice(2)
const option = 'button[data-option-id]'
await play(file, async ({ capture, find, click, key, wheel, wait, record, press, center }) => {
  const choice = name => capture(name, option, node => {
    const panel = node.closest('.teaching-interaction')
    return { prompt: panel.querySelector('p')?.innerText, feedback: panel.querySelector('[role=status]')?.innerText,
      options: Array.from(panel.querySelectorAll('button[data-option-id]'), el => ({
        text: el.innerText, selected: el.getAttribute('aria-pressed') === 'true' })) }
  })
  await wait(1700)
  for (const n of [1, 2]) {
    await choice(n + '-entry')
    await click(option, 1)
    await choice(n + '-wrong')
    if (mode === 'edit') return
    await click(option, 0)
    await choice(n + '-right')
    const evidence = await find('button:has-text("看交点证据")', 0, true)
    if (evidence) {
      const [x, y] = await center(evidence)
      if (y > 0 && y < 835) {
        await press('看交点证据', x, Math.min(y, 797))
        await wait(900)
        await record(n + '-evidence', {})
      }
    }
    // 前两页的原生单选界面都在右侧，用同一对象下第一项的文字判断是否已翻页。
    const first = await find(option, 0, true)
    if (first && (await first.innerText()).includes(n === 1 ? '竹耙晚留下' : '玩具车晚留下')) {
      await key('ArrowRight')
    }
  }
  await wait(1100)
  const inspectLast = async name => {
    const controls = []
    for (const text of ['车最后', '竹耙最后', '还定不下来']) {
      const item = await find('button:has-text("' + text + '")', 0, true)
      if (item) controls.push(text)
    }
    await record(name, { choices: controls })
    return controls
  }
  const options = await inspectLast('3-entry')
  if (options.length) {
    for (const text of options) {
      await click('button:has-text("' + text + '")')
      await record('3-choice-' + options.indexOf(text), {})
    }
  } else {
    await wheel(1030, 490, 560)
    await inspectLast('3-wheel')
  }
  await key('ArrowLeft')
  await record('back', {})
})
