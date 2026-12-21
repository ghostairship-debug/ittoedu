// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { pageFromHtml } from '../../src/shared/html/presentationScriptPages'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const steps = '<!doctype html><body><h1>拼图</h1><section style="display:flex">' +
  '<article data-guoling-reveal="边角" aria-label="边角"><b>STEP 1 · 找到边角</b><p>线索甲</p></article>' +
  '<article data-guoling-reveal="图案" aria-label="中间"><b>STEP 2 · 完成图案</b><p>线索乙</p></article></section></body>'

it('keeps printed numbering and layout distinct from explicit reveal steps', () => {
  const numbered = '<section class="steps"><div>STEP 1 · 拼图</div><div>STEP 2 · 检查</div></section>'
  expect(pageFromHtml(numbered, '', 0, 2, [], 'inline').reveals).toBeUndefined()
  expect(pageFromHtml(steps, '', 1, 2, [], 'inline').reveals).toEqual([
    { title: '边角', show: ['边角'] }, { title: '图案', show: ['中间'] },
  ])
})

it('keeps one editable HTML source through undo, redo and cold reopen, then reveals both cards in place before turning', async () => {
  const f = await htmlGlxFixture('')
  const { documentId } = await f.workflow({ slides: [steps, '<h1>拼图完成</h1>'] })
  const session = f.host.registry.get(documentId)
  const source = () => modelToProjectData(session.read().model).files['index.html']
  expect(source()).not.toContain('data-guoling-reveal')
  const edit = await f.edit(documentId)
  await edit('file.patch', { path: 'index.html', oldText: '线索甲', newText: '修改后的线索' })
  expect(source()).toContain('修改后的线索')
  for (const type of ['undo', 'redo'] as const) {
    const { epoch, revision } = session.read()
    expect(await session.execute({ documentId, epoch, actor: 'human', baseRevision: revision,
      operationId: randomUUID(), mutation: { type } })).toMatchObject({ status: 'applied' })
    expect(source()).toContain(type === 'undo' ? '线索甲' : '修改后的线索')
    expect(source()).toContain('线索乙')
  }
  const page = await f.offline(await f.reopen(documentId))
  const frame = page.frameLocator('[data-page="start"] iframe')
  const cards = frame.locator('article')
  expect(await cards.locator('p').allTextContents()).toEqual(['修改后的线索', '线索乙'])
  const visible = () => cards.evaluateAll(items => items.map(item => getComputedStyle(item).visibility === 'visible'))
  const positions = () => cards.evaluateAll(items => items.map(item => item.getBoundingClientRect().x))
  const before = await positions()
  expect(before[1]).toBeGreaterThan(before[0]!)
  expect(await visible()).toEqual([false, false])
  for (const [name, expected] of [
    ['下一步', [true, false]], ['下一步', [true, true]], ['上一步', [true, false]], ['上一步', [false, false]],
  ] as const) {
    await frame.getByRole('button', { name }).click()
    expect(await visible()).toEqual(expected)
    expect(await positions()).toEqual(before)
  }
  for (let i = 0; i < 3; i++) await frame.getByRole('button', { name: '下一步' }).click()
  expect(await page.frameLocator('[data-page="page-2"] iframe').getByText('拼图完成').isVisible()).toBe(true)
}, 30000)
