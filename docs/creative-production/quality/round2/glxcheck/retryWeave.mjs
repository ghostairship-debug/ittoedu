// 已有前两页作答证据。只补测第三页，翻到此页后让首次截图最多等 45 秒。
import { play } from './offline.mjs'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'

await play(process.argv[2], async ({ click, wait, record, capture, find }) => {
  const next = '[data-guoling-nav="step.next"]'
  const back = '[data-guoling-nav="step.previous"]'
  const option = 'button[data-option-id]'
  const read = el => {
    const panel = el.closest('.teaching-interaction')
    return {
      prompt: panel.querySelector('p')?.innerText,
      options: Array.from(panel.querySelectorAll('button[data-option-id]'), b => ({
        text: b.innerText, selected: b.getAttribute('aria-pressed') === 'true'
      })),
      feedback: panel.querySelector('[role=status]').innerText
    }
  }
  await wait(1500)
  await click(next)
  await wait(1300)
  const started = performance.now()
  await click(next)
  await wait(1300)
  await record('3-arrival', {})
  const elapsed = Math.round(performance.now() - started)
  console.log('第二次按下一页至首次截图结束，含定位和等待', elapsed, 'ms')
  const entry = await (await find(option)).evaluate(read)
  await record('3-entry', { ...entry, elapsedUntilScreenshotMs: elapsed })
  assert.match(entry.prompt, /24/)
  assert.equal(entry.feedback, '')
  for (const [index, name] of [[2, '3-wrong'], [0, '3-right']]) {
    await click(option, index)
    const state = await capture(name, option, read)
    assert(state.options[index].selected && state.feedback)
  }
  for (const n of [2, 1]) {
    await click(back)
    await wait(1000)
    const state = await capture(n + '-return', option, read)
    assert.match(state.prompt, n === 2 ? /47/ : /最短/)
  }
})
