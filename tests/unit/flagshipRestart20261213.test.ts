// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { resolveGlxNavigation } from '../../src/renderer/glx/glxNavigation'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('follows reordered pages for relative navigation, keeps fixed destinations and clears the draft only on restart', async () => {
  const f = await htmlGlxFixture('')
  const draft = await f.workflow({ slides: [
    '<h1>封面</h1><input aria-label="意见"><button data-guoling-nav="next">继续</button>' +
      '<button data-guoling-nav="course.restart">从头开始</button>',
    '<h1>初判</h1><button data-guoling-nav="step.previous">回看</button>',
    '<h1>结尾</h1><button>重新开始</button><button data-guoling-nav="page-2">回看初判</button>' +
      '<button data-guoling-nav="page-1">回到封面</button><button data-guoling-nav="course.restart">再来一轮</button>',
  ] })
  await applyProjectEditToSession(f.host.registry.get(draft.documentId), {
    operationId: randomUUID(), expectedRevision: draft.revision, operations: [{ op: 'page.move', pageId: 'page-3', index: 1 }],
  }, { actor: 'human' })
  const project = await f.reopen(draft.documentId)
  expect(project.deck.pages.map(p => p.title)).toEqual(['封面', '结尾', '初判'])
  const page = await f.offline(project)
  const active = page.frameLocator('section[data-page]:not([hidden]) iframe')
  const button = (name: string) => active.getByRole('button', { name })
  const draftText = active.getByLabel('意见')
  await draftText.fill('暂缓刊发')
  await button('继续').click()
  expect(await active.locator('h1').textContent()).toBe('结尾')
  await button('重新开始').click()
  expect(await active.locator('h1').textContent()).toBe('结尾')
  await button('回看初判').click()
  expect(await active.locator('h1').textContent()).toBe('初判')
  await button('回看').click()
  await button('回到封面').click()
  expect(await draftText.inputValue()).toBe('暂缓刊发')
  await button('继续').click()
  await Promise.all([page.waitForEvent('load'), button('再来一轮').click()])
  expect(await draftText.inputValue()).toBe('')

  // The sandbox asks its owner to reset every visited page, including when
  // the user is already at the entry page.
  const preview = (path: string) => renderGlxSource(project, path, { mediaUrl: () => '', renderOffice: async () => '' })
  await page.setContent('<iframe sandbox="allow-scripts"></iframe><script>onmessage=e=>{if(e.data.type==="glx.navigate") document.title=JSON.stringify(e.data)}</script>')
  const load = async (path: string) => page.locator('iframe').evaluate((frame: HTMLIFrameElement, html) => { frame.srcdoc = html }, await preview(path))
  const frame = page.frameLocator('iframe')
  for (const [path, id, label] of [['page-3.html', 'page-3', '再来一轮'], ['index.html', 'start', '从头开始']] as const) {
    await page.evaluate(() => { document.title = '' })
    await load(path)
    await frame.getByText(label).click()
    await expect.poll(() => page.title()).not.toBe('')
    expect(resolveGlxNavigation(project, id, undefined, JSON.parse(await page.title())))
      .toMatchObject({ pageId: 'start', reset: true, restart: true })
  }
}, 30000)
