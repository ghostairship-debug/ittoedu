import { play } from './offline.mjs'
const [file, mode] = process.argv.slice(2)
await play(file, async ({ capture, click, wait }) => {
  const next = '[data-guoling-nav="step.next"]', back = '[data-guoling-nav="step.previous"]'
  const snap = async name => {
    const s = await capture(name, '#fb', el => {
      const scope = el.getRootNode()
      const one = selector => scope.querySelector(selector)
      const path = one('.trace')
      return {
        title: one('h1')?.innerText, guess: one('.choice[aria-pressed=true]')?.innerText,
        feedback: el.innerText, discussion: one('#discuss')?.innerText,
        labels: [...scope.querySelectorAll('#dir2,#d1,#d2')].map(e => e.textContent),
        switches: [...scope.querySelectorAll('line.switch')].map(line =>
          ['x1', 'y1', 'x2', 'y2'].map(key => Number(line.getAttribute(key)))),
        trackColor: getComputedStyle(one('.track')).stroke,
        trace: path && getComputedStyle(path).opacity === '1' ? path.getAttribute('d') : null
      }
    })
    console.log(name, s.title.slice(0, 6), s.feedback.slice(0, 24))
  }
  const step = async (selector, name) => {
    await click(selector)
    if (selector.startsWith('[data-guoling-nav')) await wait(640)
    await snap(name)
  }
  await wait(1500)
  await snap('1-entry')
  await step('#reveal', '1-no-guess')
  await step('[data-home="fox"]', '1-fox')
  await step('#reveal', '1-wrong')
  if (mode === 'edit') return
  await step('[data-home="rabbit"]', '1-retry')
  await step('#reveal', '1-right')
  await step(next, '2-entry')
  await step('#launch', '2-left')
  await step('#toggle', '2-switch')
  await step('#launch', '2-right')
  await step(next, '3-entry')
  await step('#launch', '3-LL')
  await step('#b2', '3-switch-2')
  await step('#launch', '3-LR')
  await step('#b2', '3-reset-2')
  await step('#b1', '3-switch-1')
  await step('#launch', '3-RL')
  await step('#b2', '3-aim')
  await step('#launch', '3-RR')
  await step(back, '2-return')
  await step(back, '1-return')
})
