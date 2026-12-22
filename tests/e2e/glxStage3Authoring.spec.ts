import { expect, test, type ElectronApplication, type FrameLocator, type Locator, type Page, type TestInfo } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createGlxBytes, createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { chooseM20Workspace, closeM20, launchM20, m20Row, m20Snapshot } from './helpers/g20M20Harness'
import { deliver, offline, save } from './helpers/glxOfficeDesktop'

test.use({ trace: 'off', video: 'off' })
const name = '投票练习.glx', original = '讲解/例题.html', sibling = '初稿/例题.html'
const target = 'answer-card'
const formula = 'x^2', nextFormula = 'x^3', fraction = '\\frac{a}{b}', nextFraction = '\\frac{c}{d}'
const source = `<!doctype html><html lang="zh"><meta charset="utf-8"><style>
body{margin:28px;font:24px sans-serif}button{font:inherit}#result{display:inline-block}code{font:16px monospace}
</style><body><h1>投票练习</h1>
<p id="inline">行内 \\(${formula}\\)</p>
<div id="block">$$${fraction}$$</div>
<p><span id="total" style="color:teal">正在计数</span> <button id="add">投一票</button></p>
<code>示例 \\(x^2\\)</code>
<div id="rawA"></div><div id="rawB"></div>
<script>
for (const id of ['rawA', 'rawB']) {
  document.getElementById(id).innerHTML = '<table><thead><tr><th>单号 / 场次</th></tr></thead></table>'
}
let total = 8
const counter = document.createElement('span')
counter.id = 'result'
document.getElementById('add').before(counter)
function update(){
  document.getElementById('total').textContent = ['累计',total,'人'].join(' ')
  counter.textContent = ['本轮',total * 3,'票'].join(' ')
}
document.getElementById('add').onclick = () => { total++; update() }
update()
</script></body></html>`
const partial = source.replace('\\(x^2\\)', '\\(x^3\\)')
const changed = partial.replace(fraction, nextFraction)
const other = source.replace('投票练习', '上次练习')

async function fixture(file: string) {
  const blocks = [
    { id: 'prior', pageId: 'start', path: sibling, shared: true, frame: { x: 12, y: 100, w: 440, h: 500, z: 1 } },
    { id: target, pageId: 'start', path: original, shared: true, frame: { x: 500, y: 100, w: 740, h: 500, z: 2 } },
  ]
  writeFileSync(file, await createGlxBytes(createGlxModel({ title: '投票练习', entry: 'index.html', files: {
    'index.html': Buffer.from('<!doctype html><h1>练习对照</h1>'), [original]: Buffer.from(source), [sibling]: Buffer.from(other),
    '.guoling/canvas.json': Buffer.from(JSON.stringify({ blocks, cameras: [], states: [] })),
  } })))
}

async function session(info: TestInfo, run: string, body: (app: ElectronApplication, page: Page) => Promise<void>) {
  const directory = info.outputPath(run), workspace = info.outputPath('files')
  mkdirSync(directory, { recursive: true })
  const { app, page } = await launchM20({ directory, workspace, profile: join(directory, 'profile') },
    { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT ?? process.env.GLX_TEST_APP })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false))
    await page.context().setOffline(true)
    expect((await page.evaluate(() => window.desktopAPI.executionSettings!.read())).connections).toEqual([])
    await chooseM20Workspace(app, page, workspace)
    await m20Row(page, name).dblclick()
    await expect(page.locator('.glx-actions')).toBeVisible({ timeout: 20000 })
    await body(app, page)
    expect((await activity(page, workspace)).sent).toEqual([])
    expect(errors).toEqual([])
  } finally { await closeM20(app) }
}

function activity(page: Page, workspace: string) {
  return page.evaluate(async root => {
    const api = window.desktopAPI.execution!, space = await api.workspace(root)
    const sent = await Promise.all(space.conversations.map(({ conversationId, workspaceId }) =>
      api.submissions({ conversationId, workspaceId })))
    const records = await Promise.all(space.conversations.map(({ workspaceId, conversationId }) =>
      api.conversation(workspaceId, conversationId)))
    return { sent: sent.flat().map(entry => entry.submissionId),
      drafts: records.filter(record => record?.inputDraft).map(record =>
        ({ text: record!.inputDraft,
          // A page can follow the active selection. The same block must not survive as both an automatic and a pinned chip.
          refs: record!.frozenContextRefs?.filter(ref => ref.pinned || ref.selection?.some(target => target.kind === 'course-instance')),
        })) }
  }, workspace)
}

const block = (page: Page, id = target) => page.locator('[data-block-id="' + id + '"] iframe.glx-frame')
async function hit(frame: Locator, selector: string) {
  await expect(frame).toBeInViewport()
  const item = frame.contentFrame().locator(selector)
  await expect(item).toBeVisible()
  const relative = await item.evaluate(node => {
    const rect = node.getBoundingClientRect()
    return { x: (rect.x + rect.width / 2) / innerWidth, y: (rect.y + rect.height / 2) / innerHeight }
  })
  const rect = (await frame.boundingBox())!
  return { x: rect.x + relative.x * rect.width, y: rect.y + relative.y * rect.height }
}

async function verifyMath(frame: FrameLocator, inline: string, display: string) {
  await expect(frame.locator('math')).toHaveCount(2)
  await expect(frame.locator('#inline math msup')).toBeVisible()
  await expect(frame.locator('#inline math annotation')).toHaveText(inline)
  await expect(frame.locator('#block math[display="block"] mfrac')).toBeVisible()
  await expect(frame.locator('#block math annotation')).toHaveText(display)
  await expect(frame.locator('code')).toHaveText('示例 \\(x^2\\)')
}

test('GLX 双击动态文案后只填入指定原件的整理草稿，行内和块级公式可改、可撤销并交付', async ({}, info) => {
  test.setTimeout(180000)
  const workspace = info.outputPath('files'), file = join(workspace, name), reader = info.outputPath('投票练习.html')
  mkdirSync(workspace, { recursive: true })
  await fixture(file)
  await session(info, 'author', async (app, page) => {
    const doc = await m20Snapshot(page, file)
    if (!doc) throw new Error('找不到打开的 GLX 文档')
    const frame = block(page)
    await verifyMath(frame.contentFrame(), formula, fraction)
    await expect(frame.contentFrame().locator('#result')).toHaveText('本轮 24 票')
    const point = await hit(frame, '#result')
    await page.mouse.dblclick(point.x, point.y)
    const editor = page.locator('.glx-source-editor')
    const code = editor.getByLabel('原件源码'), latex = editor.getByLabel('公式 LaTeX')
    await expect(code).toHaveValue(source)
    await expect(editor.getByRole('alert')).toContainText('无法唯一定位')
    await expect(editor.getByLabel('选中文字')).toHaveCount(0)
    const liveText = await hit(editor.locator('iframe'), '#total')
    await page.mouse.click(liveText.x, liveText.y)
    await expect(editor.getByLabel('行内 CSS')).toHaveValue('color:teal')
    await expect(editor.getByRole('alert')).toContainText('无法唯一定位这处文字')
    await expect(editor.getByLabel('选中文字')).toHaveCount(0)
    const organize = editor.getByRole('button', { name: 'AI 整理源码' })
    await organize.click()
    const input = page.getByRole('textbox', { name: '给果铃AI发消息', exact: true })
    await expect(input).toHaveValue(/请只整理当前工程的网页原件/)
    const text = await input.inputValue()
    expect(text).toContain(JSON.stringify(original))
    expect(text).not.toContain(sibling)
    expect(text).toContain('累计 8 人')
    expect(text).toContain('span#total')
    expect(text).not.toContain('本轮 24 票')
    expect(text).not.toContain('#result')
    await expect.poll(async () => (await activity(page, workspace)).drafts).toMatchObject([{
      text, refs: [{ documentId: doc.documentId, epoch: doc.epoch, revision: doc.revision, pinned: true,
        selection: [{ kind: 'course-instance', surfaceId: 'start', instanceId: target }] }],
    }])
    expect((await activity(page, workspace)).sent).toEqual([])
    expect((await m20Snapshot(page, file))?.revision).toBe(doc.revision)
    await expect(code).toHaveValue(source)
    // Both repeated headers in the 22-page example have the same final four elements.
    const header = await hit(editor.locator('iframe'), '#rawB th')
    await page.mouse.click(header.x, header.y)
    await expect(editor.getByRole('alert')).toContainText('无法唯一定位')
    await organize.click()
    await expect(input).toHaveValue(/单号 \/ 场次/)
    expect(await input.inputValue()).toContain('div#rawB')
    expect(await input.inputValue()).not.toContain('div#rawA')
    const inline = await hit(editor.locator('iframe'), '#inline math msup')
    await page.mouse.click(inline.x, inline.y)
    await expect(latex).toHaveValue(formula)
    await latex.fill(nextFormula)
    await expect(organize).toBeDisabled()
    const apply = editor.getByRole('button', { name: '应用修改' })
    await apply.click()
    await expect(code).toHaveValue(partial)
    await verifyMath(editor.frameLocator('iframe'), nextFormula, fraction)
    await editor.getByLabel('选择公式').selectOption('1')
    await expect(latex).toHaveValue(fraction)
    await latex.fill('\\frac{')
    await expect(apply).toBeDisabled()
    await expect(editor.getByRole('alert')).toBeVisible()
    await latex.fill(nextFraction)
    await apply.click()
    await expect(code).toHaveValue(changed)
    await verifyMath(editor.frameLocator('iframe'), nextFormula, nextFraction)
    await editor.getByRole('button', { name: '返回画布' }).click()
    const actions = page.locator('.glx-actions')
    await actions.getByTitle('撤销', { exact: true }).click()
    await verifyMath(frame.contentFrame(), nextFormula, fraction)
    await actions.getByTitle('撤销', { exact: true }).click()
    await verifyMath(frame.contentFrame(), formula, fraction)
    await actions.getByTitle('重做', { exact: true }).click()
    await verifyMath(frame.contentFrame(), nextFormula, fraction)
    await actions.getByTitle('重做', { exact: true }).click()
    await verifyMath(frame.contentFrame(), nextFormula, nextFraction)
    await verifyMath(block(page, 'prior').contentFrame(), formula, fraction)
    await save(page)
    await deliver(page, app, reader)
  })
  const model = await readGlxModel(file)
  expect(Buffer.from(model.resources.assets[original]).toString('utf8')).toBe(changed)
  expect(Buffer.from(model.resources.assets[sibling]).toString('utf8')).toBe(other)
  await session(info, 'cold', async (_app, page) => {
    await verifyMath(block(page).contentFrame(), nextFormula, nextFraction)
    await verifyMath(block(page, 'prior').contentFrame(), formula, fraction)
    const point = await hit(block(page), '#inline math msup')
    await page.mouse.dblclick(point.x, point.y)
    await expect(page.getByLabel('公式 LaTeX')).toHaveValue(nextFormula)
    await expect(page.getByLabel('原件源码')).toHaveValue(changed)
  })
  await offline(reader, async page => {
    const frame = page.frameLocator('[data-block="answer-card"] iframe')
    await verifyMath(frame, nextFormula, nextFraction)
    await verifyMath(page.frameLocator('[data-block="prior"] iframe'), formula, fraction)
    await frame.getByRole('button', { name: '投一票' }).click()
    await expect(frame.locator('#result')).toHaveText('本轮 27 票')
    await expect(frame.locator('#total')).toHaveText('累计 9 人')
  })
})
