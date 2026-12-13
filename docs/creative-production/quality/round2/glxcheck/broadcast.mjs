import { play } from './offline.mjs'
import assert from 'node:assert/strict'

const [file, mode] = process.argv.slice(2)
const option = 'button[data-option-id]'

function inspect(button) {
  const panel = button.closest('.teaching-interaction')
  const status = panel.querySelector('[role=status]')
  // 判读时也要看包住题卡的滚动区，单看题卡自身会漏掉外层的裁切。
  const box = el => {
    const { left, top, right, bottom } = el.getBoundingClientRect()
    return [left, top, right, bottom].map(Math.round)
  }
  const clips = []
  let top = 0, bottom = innerHeight
  for (let el = panel; el; el = el.parentElement ?? el.getRootNode().host) {
    if (getComputedStyle(el).overflowY === 'visible') continue
    const [, t, , b] = box(el)
    top = Math.max(top, t)
    bottom = Math.min(bottom, b)
    if (el.scrollHeight > el.clientHeight) {
      clips.push({ box: box(el), offset: el.scrollTop, height: el.clientHeight, total: el.scrollHeight })
    }
  }
  const [, y1, , y2] = box(status)
  return {
    prompt: panel.querySelector('p')?.innerText,
    options: Array.from(panel.querySelectorAll('button[data-option-id]'), el => ({
      text: el.innerText, selected: el.getAttribute('aria-pressed') === 'true', box: box(el)
    })),
    feedback: status.innerText, feedbackBox: box(status), clips, top, bottom,
    feedbackInView: !!status.innerText && y1 >= top && y2 <= bottom
  }
}

await play(file, async ({ capture, click, wheel, wait }) => {
  const snap = async name => {
    const state = await capture(name, option, inspect)
    console.log(name, state.prompt, state.options.map(item => item.selected), state.feedbackInView, state.feedback.slice(0, 15))
    return state
  }
  await wait(1500)
  for (const n of [1, 2, 3]) {
    const entry = await snap(n + '-entry')
    assert.equal(entry.feedback, '')
    for (const letter of (mode === 'edit' ? 'C' : n === 2 ? 'ACB' : 'ABC')) {
      const index = 'ABC'.indexOf(letter)
      const name = n + '-' + letter
      await click(option, index)
      const state = await snap(name)
      assert(state.options[index].selected && state.feedback)
      if (!state.feedbackInView) {
        await wheel(1050, 465, 340)
        await snap(name + '-wheel')
      }
    }
    if (mode === 'edit') return
    if (n < 3) await click('[data-guoling-nav="step.next"]')
  }
  for (const n of [2, 1]) {
    await click('[data-guoling-nav="step.previous"]')
    await snap(n + '-return')
  }
})
