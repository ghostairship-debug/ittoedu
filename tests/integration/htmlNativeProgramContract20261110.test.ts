// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { prepareGlxWorkflowCreation } from '../../src/main/workbench/execution/creationWorkflow'
import { applyProjectEditToSession, modelToProjectData } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

const original = JSON.parse(readFileSync(new URL('../fixtures/nativeDeclarationProgram20261110.json', import.meta.url), 'utf8')) as {
  operations: Array<{ content: string }>; plainProgram: string
}

// Keep the archived form, scripts, grid and classroom text. In the new input
// the headings and captions are ordinary HTML in their original positions.
const captions = [
  ['<h1 style="margin:0;height:62px;font-size:34px;color:#123b49">22｜设计一项校园改造建议</h1>',
    '<p style="margin:0;height:35px;font-size:20px;color:#27616a">从校园真实观察出发：提出一项可讨论、可调整的改造建议。</p>'],
  ['<h1 style="margin:0;height:62px;font-size:34px;color:#123b49">23｜交流、质疑与改进</h1>',
    '<p style="margin:0;height:40px;font-size:21px;color:#27616a">听建议，不只问“好不好”——用证据检验，也给方案留出修改空间。</p>',
    '<b style="display:block;height:64px;font-size:20px;color:#174c4b">反馈句式：我用____作为依据；我担心还要考虑____；建议先____，再观察____。</b>'],
  ['<h1 style="margin:0;height:62px;font-size:34px;color:#123b49">24｜回到那场雨：我们的行动</h1>',
    '<b style="height:42px;font-size:23px;color:#27616a">一滴雨的路径，连着校园的选择。</b>',
    '<b style="height:48px;font-size:18px;color:#174c4b">目标不是让所有雨水都消失，而是理解雨水去向，在安全、适用、可维护的前提下，让校园更好地蓄、渗、净、用。</b>'],
]
const slides = original.operations.map(({ content }, index) => {
  let next = 0
  return content.replace(/<guoling-native [^>]*><\/guoling-native>/g, () => captions[index]![next++]!)
})

it('commits the three campus pages in one undo step and runs the saved form offline', async () => {
  const f = await htmlGlxFixture(slides[0]!)
  const draft = await prepareGlxWorkflowCreation({
    mode: 'create', kind: 'glx-v2', destination: '校园.glx', manuscript: { slides },
  }, f.resolve)
  const opened = await f.host.createGlx(draft.model)
  const session = f.host.registry.get(opened.documentId)
  const commits: unknown[] = []
  const unsubscribe = session.subscribeCommits(commit => commits.push(commit))
  try {
    const input = { operationId: 'adopt', expectedRevision: opened.revision, operations: draft.operations }
    expect(await applyProjectEditToSession(session, input, { actor: 'human' }))
      .toMatchObject({ status: 'applied', pageCount: 3 })
    expect(session.read().undoDepth).toBe(opened.undoDepth + 1)
    expect(commits).toHaveLength(1)
  } finally { unsubscribe() }
  const history = async (type: 'undo' | 'redo') => {
    expect(await session.execute({ documentId: opened.documentId, epoch: opened.epoch, operationId: type,
      baseRevision: session.readIdentity().revision, actor: 'human', mutation: { type } })).toMatchObject({ status: 'applied' })
  }
  await history('undo')
  expect(modelToProjectData(session.read().model)).toEqual(modelToProjectData(opened.model))
  await history('redo')
  const project = await f.reopen(opened.documentId)
  expect(project.deck.pages.map(p => project.files[p.path])).toEqual(slides)
  const page = await f.offline(project)
  const start = page.frameLocator('[data-page="start"] iframe')
  expect(await start.locator('h1').innerText()).toContain('设计一项校园改造建议')
  expect(await start.locator('h1 + p').innerText()).toContain('从校园真实观察出发')
  await start.locator('#loc').fill('教学楼南侧')
  await start.locator('#measure').selectOption({ index: 1 })
  await start.locator('#save').click()
  expect(await start.locator('#status').innerText()).toContain('已保存')
  await page.reload()
  expect(await start.locator('#loc').inputValue()).toBe('教学楼南侧')
  expect(await start.locator('#measure').inputValue()).toContain('透水铺装')
  await start.locator('#clear').click()
  expect(await start.locator('#loc').inputValue()).toBe('')
  expect(await start.locator('#status').innerText()).toContain('已清空')
  for (const [id, title] of [['page-2', '交流、质疑与改进'], ['page-3', '回到那场雨：我们的行动']] as const) {
    await page.getByRole('button', { name: '下一页', exact: true }).click()
    expect(await page.frameLocator('[data-page="' + id + '"] iframe').locator('h1').innerText()).toContain(title)
  }
}, 30_000)

it('keeps an ordinary program interactive without changing the selection when the budget changes', async () => {
  const f = await htmlGlxFixture(original.plainProgram)
  const project = await f.reopen((await f.desktop()).documentId)
  expect(project.files[project.manifest.entry]).toBe(original.plainProgram)
  const page = await f.offline(project)
  expect(await page.locator('#chosen').innerText()).toBe('草地')
  await page.locator('#budget').fill('5000')
  expect(await page.locator('#status').innerText()).toContain('超预算')
  expect(await page.locator('#chosen').innerText()).toBe('草地')
  await page.locator('[data-id="brick"]').click()
  expect(await page.locator('#chosen').innerText()).toBe('透水砖')
  expect(await page.locator('#saved').innerText()).toBe('500 L')
  await page.locator('#budget').fill('10000')
  expect(await page.locator('#status').innerText()).toContain('预算内')
}, 30_000)

it('retains inert examples, custom data, tables and an independent live iframe in the HTML original', async () => {
  const sample = '<guoling-native data-native=\'{"nativeType":"text","inputs":{"text":"模板数据"}}\'></guoling-native>'
  const html = '<section data-gl-layout="stage"><h1>独立标题</h1><table><tr><td>表格</td></tr></table></section>' +
    '<template>' + sample + '</template><!--' + sample + '--><script>window.example=' + JSON.stringify(sample) + '</script>' +
    '<guoling-native><script type="application/json">{"nativeType":"unknown","kept":true}</script></guoling-native>' +
    '<iframe title="局部程序" srcdoc="&lt;button onclick=&quot;this.textContent=42&quot;&gt;运行&lt;/button&gt;"></iframe>'
  const f = await htmlGlxFixture(html)
  const project = await f.reopen((await f.workflow({ content: html })).documentId)
  expect(project.files[project.manifest.entry]).toBe(html)
  const page = await f.offline(project)
  expect(await page.locator('h1').innerText()).toBe('独立标题')
  expect(await page.locator('td').innerText()).toBe('表格')
  expect(await page.evaluate(() => Reflect.get(window, 'example'))).toBe(sample)
  expect(await page.locator('guoling-native script').textContent()).toBe('{"nativeType":"unknown","kept":true}')
  const button = page.frameLocator('iframe[title="局部程序"]').locator('button')
  await button.click()
  expect(await button.innerText()).toBe('42')
}, 30_000)

it('edits the unmodified archived source through the current project writer without interpreting its private tags', async () => {
  const source = original.operations[0]!.content
  const f = await htmlGlxFixture(source)
  const opened = await f.desktop()
  const edit = await f.edit(opened.documentId)
  const path = modelToProjectData(opened.model).manifest.entry
  expect(await edit('file.read', { path })).toMatchObject({ kind: 'read', data: { content: source } })
  const change = { oldText: '课堂建议不是工程结论', newText: '课堂建议仍不是工程结论' }
  expect(await edit('file.patch', { path, ...change })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const project = await f.reopen(opened.documentId)
  expect(project.files[path]).toBe(source.replace(change.oldText, change.newText))
})
