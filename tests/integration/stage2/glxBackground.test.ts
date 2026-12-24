// @vitest-environment node
import { expect, it } from 'vitest'
import { launchTestChromium } from '../../helpers/launchTestChromium'
import { compileDelivery } from '../../../src/core/delivery'
import { backgroundForPage, buildToc, parseProject } from '../../../src/core/v2/guolingProject'
import { projectDelivery } from '../../../src/core/v2/glxDeliveryScope'
import { chapterOperations } from '../../../src/core/v2/chapterOperations'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { editBackground } from '../../../src/core/v2/glxBackground'

it('章节与步骤分别继承颜色和图片，选页导出后切换步骤恢复原页背景', async () => {
  const pages = [['上篇', '序'], ['上篇', '内容'], ['下篇', '序'], ['上篇', '序']].map((chapterPath, i) => ({
    id: 'p' + i, title: '页' + i, chapterPath, path: i + '.html', width: 600, height: 400,
  }))
  const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1" fill="' + color + '"/></svg>'
  const session = new ProjectEditSession(parseProject({
    manifest: { schemaVersion: 2, projectId: 'visual', title: '章与页', entry: '0.html' },
    deck: { pages, toc: buildToc(pages), background: { image: 'all.svg', color: '#111' }, showControls: true },
    canvas: { blocks: [], cameras: [], states: [
      { id: 'first', name: '开场', initial: true, pageId: 'p0' },
      { id: 'again 复看', name: '重看', pageId: 'p0' },
    ] },
    bindings: { links: [] }, files: { '0.html': '<p>甲</p>', '1.html': '<p>乙</p>', '2.html': '<p>丙</p>', '3.html': '<p>丁</p>',
      'all.svg': svg('red'), 'local.svg': svg('blue'), 'again.svg': svg('green') },
  }))
  session.edit({ operationId: 'styles', expectedRevision: 0, operations: [
    editBackground('p0', { depth: 1 }, { color: '#322' }),
    editBackground('p0', { depth: 2 }, { image: 'local.svg' }),
    editBackground('p0', 'page', { color: '#456' }),
    editBackground('p0', { stateId: 'again 复看' }, { color: '#abc', image: 'again.svg' }),
  ] })
  const p = session.snapshot()
  expect(p.deck.pages.map(page => backgroundForPage(p, page))).toEqual([
    { image: 'local.svg', color: '#456' }, { image: 'all.svg', color: '#322' }, { image: 'all.svg', color: '#111' },
    { image: 'all.svg', color: '#111' },
  ])
  session.edit({ operationId: 'clear', expectedRevision: 1, operations: [
    editBackground('p0', { stateId: 'again 复看' }, undefined), editBackground('p0', 'page', undefined),
  ] })
  const restored = session.snapshot()
  expect(backgroundForPage(restored, restored.deck.pages[0], restored.canvas.states[1])).toEqual({ image: 'local.svg', color: '#322' })
  session.undo()
  session.edit({ operationId: 'rename', expectedRevision: session.revision,
    operations: chapterOperations(p.deck, { type: 'rename', at: [0], name: '开篇' }) })
  const renamed = session.snapshot()
  expect(backgroundForPage(renamed, renamed.deck.pages[1])).toEqual({ image: 'all.svg', color: '#322' })
  expect(backgroundForPage(renamed, renamed.deck.pages[3])).toEqual({ image: 'all.svg', color: '#111' })
  const draft = projectDelivery(session.snapshot(), { pageIds: ['p0'] })
  expect(Object.keys(draft.files).sort()).toEqual(['0.html', 'again.svg', 'local.svg'])
  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3000)
    await page.setContent((await compileDelivery(draft)).html)
    const style = () => page.locator('section[data-page=p0]').evaluate(el => {
      const s = getComputedStyle(el)
      return [s.backgroundColor, s.backgroundImage]
    })
    const initial = await style()
    expect(initial[0]).toBe('rgb(68, 85, 102)')
    expect(initial[1]).toContain('data:image/')
    await page.locator('#states summary').click()
    await page.getByRole('button', { name: '重看' }).click()
    const next = await style()
    expect(next[0]).toBe('rgb(170, 187, 204)')
    expect(next[1]).toContain('data:image/')
    expect(next[1]).not.toBe(initial[1])
    await page.locator('#states summary').click()
    await page.getByRole('button', { name: '开场' }).click()
    expect(await style()).toEqual(initial)
  } finally { await browser.close() }
})
