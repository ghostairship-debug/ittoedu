import { expect, test, type Locator } from '@playwright/test'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chooseM20Workspace, closeM20, launchM20 } from './helpers/g20M20Harness'
import { m23Snapshot, openM23Html } from './helpers/g20M23Harness'

const source = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>课堂投票</title>
<style>
body { margin: 32px; font: 20px/1.6 sans-serif } button { font: inherit; padding: 8px 20px }
#phone { display: none }
@media (max-width: 480px) { #desktop { display: none } #phone { display: block } }
</style>
<body><p id="desktop">桌面布局</p><p id="phone">手机布局</p>
<button>投一票</button> <output>0</output>
<script>
let votes = 0
document.querySelector('button').onclick = () => { document.querySelector('output').textContent = ++votes }
</script></body></html>`

const preview = (editor: Locator) => editor.frameLocator('iframe[title="HTML 预览"]')
const viewport = (editor: Locator) => preview(editor).locator('body').evaluate(() => [window.innerWidth, window.innerHeight])
const phone = (editor: Locator) => editor.getByRole('button', { name: '手机尺寸预览', exact: true })

async function showPhone(editor: Locator) {
  await expect(phone(editor)).toHaveAttribute('aria-pressed', 'false')
  await phone(editor).click()
  await expect(phone(editor)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => viewport(editor)).toEqual([390, 844])
}

test('离线 HTML 预览切换手机和桌面布局时保留页面交互状态，文档不变', async ({}, info) => {
  test.setTimeout(90_000)
  const workspace = info.outputPath('workspace'), name = '课堂投票.html'
  const sample = process.env.GUOLING_PHONE_SAMPLE, shot = process.env.GUOLING_PHONE_SHOT || info.outputPath('phone.png')
  mkdirSync(workspace, { recursive: true })
  writeFileSync(join(workspace, name), source)
  if (sample) copyFileSync(sample, join(workspace, '首稿.html'))

  const previous = process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
  process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = '1'
  const { app, page } = await launchM20({ directory: info.outputDir, workspace, profile: info.outputPath('profile') }).finally(() => {
    if (previous === undefined) delete process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE
    else process.env.GUOLING_OFFICE_OFFLINE_ACCEPTANCE = previous
  })
  try {
    await chooseM20Workspace(app, page, workspace)
    const editor = await openM23Html(page, name), frame = preview(editor)
    await expect(editor.getByRole('button', { name: '编辑', exact: true })).toBeEnabled()
    const before = await m23Snapshot(page, join(workspace, name))
    if (!before) throw new Error('未找到已打开的投票文档')
    const vote = async (count: number) => {
      // Submit the hidden Electron window's iframe hit-test surface after a resize.
      await app.evaluate(async ({ BrowserWindow }) => {
        await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
      })
      await frame.getByRole('button', { name: '投一票' }).click()
      await expect(frame.locator('output')).toHaveText(String(count))
    }
    await expect(frame.getByText('桌面布局')).toBeVisible()
    await vote(1)
    const desktop = await viewport(editor)
    await showPhone(editor)
    await expect(frame.getByText('手机布局')).toBeVisible()
    await expect(frame.locator('output')).toHaveText('1')
    await vote(2)
    if (!sample) await editor.screenshot({ path: shot, scale: 'css' })
    await phone(editor).click()
    await expect(phone(editor)).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => viewport(editor)).toEqual(desktop)
    await expect(frame.getByText('桌面布局')).toBeVisible()
    await expect(frame.locator('output')).toHaveText('2')
    expect(await m23Snapshot(page, join(workspace, name))).toMatchObject({
      documentId: before.documentId, revision: before.revision, dirty: false, undoDepth: before.undoDepth,
      model: { kind: 'text', source },
    })

    if (sample) {
      const draft = await openM23Html(page, '首稿.html')
      await showPhone(draft)
      await draft.screenshot({ path: shot, scale: 'css' })
    }
  } finally { await closeM20(app) }
})
