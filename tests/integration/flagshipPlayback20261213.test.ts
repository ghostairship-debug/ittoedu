// @vitest-environment node
import { writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('plays the authored choice, grouped letters and last step in a standalone offline page', async () => {
  const f = await htmlGlxFixture('')
  await writeFile(f.file('夜报.md'), [
    '## 分线来电', '~~~html',
    '<h1>仅凭全港合计，能断定两线都变慢了吗？</h1>',
    '<button onclick="document.querySelector(\'output\').textContent=\'再查两线数据\'">A. 能</button>',
    '<button onclick="document.querySelector(\'output\').textContent=\'还要看分线来电\'">B. 不能</button>',
    '<output></output>',
    '<p id="step-1" aria-label="近湾" data-guoling-reveal="第一封">90% → 95%</p>',
    '<p aria-label="外岛" data-guoling-reveal="第二封">50% → 60%</p>',
    '<p data-guoling-reveal="第一封">近湾上升五个百分点</p>',
    '<button data-guoling-nav="step.next">读来电</button>',
    '<button data-guoling-nav="course.restart">重新开始</button>',
    '~~~',
  ].join('\n'))
  const draft = await f.workflow({ pagesFrom: '夜报.md' })
  const project = await f.reopen(draft.documentId)
  expect(project.deck.pages.map(p => p.title)).toEqual(['分线来电'])
  const page = await f.offline(project)
  const feedback = page.locator('output')
  for (const [name, answer] of [['A. 能', '再查两线数据'], ['B. 不能', '还要看分线来电']] as const) {
    await page.getByRole('button', { name }).click()
    expect(await feedback.textContent()).toBe(answer)
  }
  const visible = () => page.locator('p').evaluateAll(items => items.map(item => getComputedStyle(item).visibility === 'visible'))
  expect(await visible()).toEqual([false, false, false])
  const next = page.getByRole('button', { name: '读来电' })
  await next.click()
  expect(await visible()).toEqual([true, false, true])
  await next.click()
  expect(await visible()).toEqual([true, true, true])
  await next.click()
  expect(await visible()).toEqual([true, true, true])
  expect(await feedback.textContent()).toBe('还要看分线来电')
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: '重新开始' }).click()])
  expect(await feedback.textContent()).toBe('')
  expect(await visible()).toEqual([false, false, false])
}, 30000)
