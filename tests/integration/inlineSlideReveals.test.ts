// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { pageFromHtml } from '../../src/shared/html/presentationScriptPages'
import { readGlxGestures } from '../../src/shared/html/v2/glxGesture'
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

it('keeps unbound slides visible and returns page-specific issues for both assembly inputs', async () => {
  const f = await htmlGlxFixture('')
  const previous = steps.replace('</body>', '<button data-guoling-nav="previous">回看</button></body>')
  const invalid = '<button data-guoling-nav="page-99">索引</button>'
  const slides = [steps, previous, invalid]
  await writeFile(f.file('演示.md'), slides.map(source => ['~~~html', source, '~~~'].join('\n')).join('\n'))
  for (const input of [{ slides }, { pagesFrom: '演示.md' }]) {
    const { files, pages, sourceDiagnostics } = await f.resolve(input)
    const html = pages.map(p => new TextDecoder().decode(files[p.path]))
    expect(html[0]).toBe(steps)
    expect(html[1]).toBe(previous.replace('data-guoling-nav="previous"', 'onclick="window.reader?.previous?.();return false"'))
    expect(html[2]).toBe(invalid)
    expect(sourceDiagnostics).toEqual(expect.arrayContaining([
      expect.stringMatching(/第 1 页.*边角、图案.*前进触发/), expect.stringMatching(/第 2 页.*边角、图案.*前进触发/),
      expect.stringMatching(/第 3 页.*page-99/),
    ]))
  }
  const plain = await f.resolve({ content: steps })
  expect(new TextDecoder().decode(plain.files[plain.pages[0]!.path])).toBe(steps)
  expect(plain.sourceDiagnostics).toBeUndefined()
  const draft = await f.workflow({ slides: [steps, previous] })
  const page = await f.offline(await f.reopen(draft.documentId))
  const frame = page.frameLocator('[data-page="start"] iframe')
  await frame.locator('article').first().waitFor({ state: 'visible' })
  expect(await frame.locator('article:visible').count()).toBe(2)
  expect(await frame.locator('[inert], button').count()).toBe(0)
  expect(await page.locator('nav button').count()).toBe(0)
}, 30000)

it('writes an editable sequence for a chosen image and advances on actual taps without claiming blank space', async () => {
  const f = await htmlGlxFixture('')
  const picture = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="35" fill="teal"/></svg>')
  const image = '<img id="cue" alt="拼图线索" src="data:image/svg+xml,' + picture + '" data-guoling-nav="step.next">'
  const draft = await f.workflow({ slides: [steps.replace('</body>', image + '</body>'), '<h1>拼图完成</h1>'] })
  const project = await f.reopen(draft.documentId)
  expect(readGlxGestures(String(project.files['index.html']))).toMatchObject([{
    selector: '#cue', trigger: { kind: 'click' }, branches: [{ actions: [
      { kind: 'show', reveal: true }, { kind: 'show', reveal: true, nextClick: true },
    ] }],
  }])
  const page = await f.offline(project)
  const touch = await page.context().browser()!.newPage({ hasTouch: true })
  await touch.context().setOffline(true)
  await touch.goto(page.url())
  const frame = touch.frameLocator('[data-page="start"] iframe')
  const cue = frame.locator('#cue')
  await cue.waitFor({ state: 'visible' })
  expect(await cue.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(80)
  const visible = () => frame.locator('article:visible').count()
  expect(await visible()).toBe(0)
  await frame.locator('body').tap({ position: { x: 700, y: 100 } })
  expect(await visible()).toBe(0)
  await cue.tap()
  expect(await visible()).toBe(1)
  await cue.tap()
  expect(await visible()).toBe(2)
  await cue.tap()
  expect(await cue.isVisible()).toBe(true)
  expect(await visible()).toBe(2)
}, 30000)

it('reopens a previously assembled manuscript with the original implicit controls intact', async () => {
  const f = await htmlGlxFixture('')
  const legacy = await readFile(new URL('../fixtures/legacySlideReveals.html', import.meta.url), 'utf8')
  const draft = await f.workflow({ slides: [legacy, '<h1>结束</h1>'] })
  const project = await f.reopen(draft.documentId)
  expect(project.files['index.html']).toBe(legacy)
  const page = await f.offline(project)
  const frame = page.frameLocator('[data-page="start"] iframe')
  await frame.getByRole('button', { name: '下一步' }).click()
  expect(await frame.locator('p:visible').allTextContents()).toEqual(['一'])
  await frame.getByRole('button', { name: '上一步' }).click()
  expect(await frame.locator('p:visible').count()).toBe(0)
}, 30000)

it('keeps explicitly authored forward and reverse controls through undo, redo and cold reopen', async () => {
  const f = await htmlGlxFixture('')
  const controls = '<button data-guoling-nav="previous">上一步</button><button data-guoling-nav="next">下一步</button>'
  const cover = '<button data-guoling-nav="next">进入拼图</button>'
  const { documentId } = await f.workflow({ slides: [cover, steps.replace('</body>', controls + '</body>'), '<h1>拼图完成</h1>'] })
  const session = f.host.registry.get(documentId)
  const source = () => modelToProjectData(session.read().model).files['page-2.html']
  expect(source()).not.toContain('data-guoling-reveal')
  expect(source()).not.toContain('onclick="window.reader?.previous')
  const edit = await f.edit(documentId)
  await edit('file.patch', { path: 'page-2.html', oldText: '线索甲', newText: '修改后的线索' })
  expect(source()).toContain('修改后的线索')
  for (const type of ['undo', 'redo'] as const) {
    const { epoch, revision } = session.read()
    expect(await session.execute({ documentId, epoch, actor: 'human', baseRevision: revision,
      operationId: randomUUID(), mutation: { type } })).toMatchObject({ status: 'applied' })
    expect(source()).toContain(type === 'undo' ? '线索甲' : '修改后的线索')
    expect(source()).toContain('线索乙')
  }
  const page = await f.offline(await f.reopen(documentId))
  const enter = page.frameLocator('[data-page="start"] iframe').getByRole('button', { name: '进入拼图' })
  await enter.click()
  const frame = page.frameLocator('[data-page="page-2"] iframe')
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
    expect(await frame.getByRole('button', { name }).isVisible()).toBe(true)
    expect(await visible()).toEqual(expected)
    expect(await positions()).toEqual(before)
  }
  await frame.getByRole('button', { name: '上一步' }).click()
  await enter.click()
  for (let i = 0; i < 3; i++) await frame.getByRole('button', { name: '下一步' }).click()
  expect(await page.frameLocator('[data-page="page-3"] iframe').getByText('拼图完成').isVisible()).toBe(true)
}, 30000)
