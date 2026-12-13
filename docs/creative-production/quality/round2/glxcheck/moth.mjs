import { play } from './offline.mjs'
const [file, mode] = process.argv.slice(2)
await play(file, async ({ capture, click, wait }) => {
  const lamp = pos => '[data-side="right"][data-pos="' + pos + '"]'
  const next = '.primary[data-guoling-nav="step.next"]', back = '[data-guoling-nav="step.previous"]'
  const snap = async name => {
    const s = await capture(name, '.feedback', el => {
      const scene = el.closest('.scene'), enter = scene.querySelector('#enter3')
      const lamps = side => Array.from(scene.querySelectorAll('[data-side="' + side + '"].on'), b => b.dataset.pos)
      return { title: scene.querySelector('h1')?.innerText, feedback: el.innerText,
        left: lamps('left'), right: lamps('right'), enterVisible: !!enter?.getClientRects().length,
        pageHeight: scene.getBoundingClientRect().height, screenHeight: innerHeight }
    })
    console.log(name, s.right.join('/'), s.feedback.slice(0, 15), s.enterVisible)
  }
  const step = async (selector, name) => {
    await click(selector)
    if (selector.includes('guoling-nav') || selector === '#enter3') await wait(640)
    await snap(name)
  }
  await wait(1500)
  await snap('1-entry')
  await step(lamp('top-in'), '1-wrong')
  await step('#restart1', '1-reset')
  await step(lamp('top-out'), '1-right')
  if (mode === 'edit') return
  await step(next, '2-entry')
  await step(lamp('top-in'), '2-wrong')
  await step('#restart2', '2-reset')
  await step(lamp('bottom-in'), '2-right')
  await step(next, '3-entry')
  await step('#check3', '3-mismatch')
  await step(lamp('bottom-out'), '3-add-bottom-out')
  await step(lamp('bottom-in'), '3-remove-bottom-in')
  await step('#reset3', '3-reset')
  await step(lamp('top-out'), '3-add-top-out')
  await step('#check3', '3-one-left')
  await step(lamp('top-in'), '3-ready')
  await step('#check3', '3-match')
  await step('#enter3', '3-enter')
  await step(back, '2-return')
  await step(back, '1-return')
})
