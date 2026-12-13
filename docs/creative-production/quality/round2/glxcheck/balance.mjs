import { play } from './offline.mjs'
const [file, mode] = process.argv.slice(2)
await play(file, async ({ capture, click, wait }) => {
  const next = '[data-guoling-nav="step.next"]'
  const back = '[data-guoling-nav="step.previous"]'
  const snap = async name => {
    const state = await capture(name, '#beam', beam => {
      const find = selector => beam.getRootNode().querySelector(selector)
      const visible = selector => !!find(selector)?.getClientRects().length
      const fruit = selector => Array.from(find(selector)?.querySelectorAll('svg') ?? [], el => ({
        label: el.getAttribute('aria-label'), x: Math.round(el.getBoundingClientRect().x),
        y: Math.round(el.getBoundingClientRect().y)
      }))
      return { title: find('h1').innerText, rotation: beam.getAttribute('transform'),
        original: visible('#originalFruit'), after: visible('#afterFruit'), revealed: visible('#answer'),
        revealDisabled: find('#reveal')?.disabled, left: fruit('#leftFruit, #fruitDisplay > div:first-child'), right: fruit('#rightFruit'),
        caption: find('.caption')?.innerText, feedback: find('#feedback')?.innerText || (visible('#answer') ? find('#answer').innerText : '') }
    })
    console.log(name, state.caption, state.rotation, state.left.length, state.right.length)
  }
  const step = async (selector, name) => {
    await click(selector)
    await wait(400)
    await snap(name)
  }
  await wait(1350)
  await snap('1-entry')
  await step('#takeBoth', '1-take')
  await step('#reveal', '1-reveal')
  if (mode === 'edit') return
  await step('#retry', '1-reset')
  await step(next, '2-entry')
  for (const n of [1, 2, 3]) await step('[data-count="' + n + '"]', '2-' + n)
  await step('#retry', '2-reset')
  await step(next, '3-entry')
  for (const action of ['leftAdd', 'rightAdd', 'rightTake']) await step('[data-action="' + action + '"]', '3-' + action)
  await step('#retry', '3-reset')
  await step(back, '2-return')
  await step(back, '1-return')
})
