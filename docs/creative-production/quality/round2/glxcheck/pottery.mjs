import { play } from './offline.mjs'

const [file, mode] = process.argv.slice(2)
await play(file, async ({ capture, click, find, center, press, wait }) => {
  const plate = async index => {
    const button = await find('button[data-plate]', index)
    await press(await button.getAttribute('aria-label'), ...await center(button.locator('.plate-svg')))
  }
  const snap = async name => {
    const state = await capture(name, '.slide[data-page]', page => {
      const feedback = page.querySelector('.feedback')
      const ring = getComputedStyle(page.querySelector('.plate-ring'))
      const cards = Array.from(page.querySelectorAll('[data-plate]'), button => ({
        name: button.querySelector('.plate-name').innerText,
        selected: button.getAttribute('aria-pressed') === 'true',
        ring: !!button.querySelector('.plate-ring')
      }))
      return { page: page.dataset.page, title: page.querySelector('h1').innerText,
        rule: page.querySelector('.rule').innerText, cards, ring: [ring.stroke, ring.strokeWidth],
        feedback: feedback.innerText, background: getComputedStyle(feedback).backgroundColor }
    })
    console.log(name, state.page, state.cards.find(card => card.selected)?.name, state.feedback)
  }
  const navigate = async (action, name) => {
    await click('[data-guoling-nav="' + action + '"]')
    await wait(720)
    await snap(name)
  }
  await wait(1400)
  for (const [page, order] of [[1, [0, 2, 1]], [2, [0, 1, 2]], [3, [1, 2, 0]]]) {
    if (page === 1) await snap('1-entry')
    else await navigate('step.next', page + '-entry')
    for (const [i, index] of order.entries()) {
      // 点图案中央，含第二柜要求找出的柜外盘。
      await plate(index)
      await snap(page + '-' + ['left', 'middle', 'right'][index])
      if (i === 0) {
        await click('[data-retry]')
        await snap(page + '-retry')
      }
    }
    if (mode === 'edit') return
  }
  await navigate('step.previous', '2-return')
  await navigate('step.previous', '1-return')
  await navigate('step.next', '2-resume')
  await navigate('step.next', '3-resume')
  await plate(1)
  await snap('3-change')
  await navigate('course.restart', '1-restart')
})
