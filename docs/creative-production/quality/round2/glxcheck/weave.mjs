// 在离线导出件上逐页检查。首存稿的翻页按钮在画布外，额外用方向键核对。
import { play } from './offline.mjs'
import assert from 'node:assert/strict'

const [file, mode = 'buttons'] = process.argv.slice(2)
const option = 'button[data-option-id]'
const labelOf = item => item.text.replace(/[^叶月星花、]/g, '')
function inspect(el) {
  const panel = el.closest('.teaching-interaction')
  const status = panel.querySelector('[role=status]')
  const box = node => {
    const { top, bottom, left, right } = node.getBoundingClientRect()
    return [left, top, right, bottom].map(Math.round)
  }
  const [left, top, right, bottom] = box(panel)
  const visible = node => {
    const [l, t, r, b] = box(node)
    return t >= Math.max(0, top) && b <= Math.min(innerHeight, bottom)
      && l >= Math.max(0, left) && r <= Math.min(innerWidth, right)
  }
  return {
    prompt: panel.querySelector('p')?.innerText, viewport: [innerWidth, innerHeight], box: box(panel),
    scrollTop: panel.scrollTop, height: panel.clientHeight, total: panel.scrollHeight,
    options: Array.from(panel.querySelectorAll('button[data-option-id]'), button => ({
      text: button.innerText, selected: button.getAttribute('aria-pressed') === 'true',
      box: box(button), fullyInPanel: visible(button)
    })),
    feedback: status.innerText, feedbackBox: box(status), feedbackInPanel: visible(status)
  }
}

await play(file, async ({ capture, click, wait, key, wheel, photo, record, find }) => {
  await wait(1400)
  const snap = async name => {
    const state = await capture(name, option, inspect)
    console.log(name, state.prompt, state.box, state.options.map(x => x.selected), state.feedback.slice(0, 14))
    return state
  }
  const nav = async forward => {
    if (mode.startsWith('keys')) await key(forward ? 'ArrowRight' : 'ArrowLeft')
    else await click(forward ? '[data-guoling-nav="step.next"]' : '[data-guoling-nav="step.previous"]')
  }
  for (const n of [1, 2, 3]) {
    if (mode === 'repair' && n < 3) {
      await snap(n + '-entry')
      await nav(true)
      await wait(1600)
      if (n === 2) await photo('3-arrival')
      continue
    }
    if (mode === 'keys-final' && n === 3) {
      await wait(1300)
      if (!await find(option, 0, true)) {
        await record('3-entry', { visibleOption: false })
        await wheel(720, 390, 720)
        await record('3-wheel', { visibleOption: !!await find(option, 0, true) })
        continue
      }
    }
    if (mode === 'keys-tail') {
      if (n < 3) await nav(true)
      else {
        await wait(900)
        await photo('3-entry')
        await wheel(720, 390, 720)
        await photo('3-wheel')
      }
      continue
    }
    const entry = await snap(n + '-entry')
    assert.equal(entry.feedback, '')
    if (mode === 'edit') {
      assert.equal(entry.prompt, '从头看，最短能重复织的一组是什么？')
      await click(option, entry.options.findIndex(item => labelOf(item) === '叶、月、叶、星、花'))
      assert((await snap('1-right')).feedback)
      return
    }
    if (mode === 'keys' && n === 1) {
      await wheel(720, 390, 540)
      await snap('1-wheel')
    }
    if (entry.box[1] > entry.viewport[1]) {
      await wheel(720, 390, 540)
      await snap(n + '-wheel')
    } else {
      // 第一题故意在第二片叶子处误判，末题先顺着读。
      let current = entry
      for (const [step, label] of [['wrong', ['', mode === 'keys' ? '叶、月' : '叶、月、叶', '叶', '月、叶、星'][n]],
        ['right', ['', '叶、月、叶、星、花', '月', '星、叶、月'][n]]]) {
        const index = entry.options.findIndex(item => labelOf(item) === label)
        assert(index >= 0, '该稿选项无 ' + label)
        const [l, t, r, b] = current.box
        const [, y1, , y2] = current.options[index].box
        if ((y1 + y2) / 2 <= t || (y1 + y2) / 2 >= b) {
          await wheel((l + r) / 2, (t + b) / 2, y1 < t ? -260 : 260)
          await snap(n + '-scroll-to-' + step)
        }
        await click(option, index)
        const selected = await snap(n + '-' + step)
        assert(selected.options[index].selected && selected.feedback)
        current = selected
      }
    }
    if (n < 3) await nav(true)
  }
  await nav(false)
  await snap('2-return')
  await nav(false)
  await snap('1-return')
})
