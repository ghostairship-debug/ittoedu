import { chromium, expect, test, type ElectronApplication, type FrameLocator, type Page } from '@playwright/test'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, launchM20 } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

const name = '失物登记.html'
const original = '蓝柄伞', revised = '蓝柄折叠伞'
// Ordinary page code recreates all three buttons and their listeners. The two lists have
// independent copies of item 42. Neither the item number nor the visible name alone is unique.
const source = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>失物登记</title>
<style>
body{margin:36px;color:#19324a;font:18px/1.5 sans-serif}
button{padding:9px 16px;cursor:pointer;font:inherit;color:inherit;background:#eff5fb;border:1px solid #a9c0d7;border-radius:8px}
section{display:grid;grid-template-columns:240px;gap:12px}
section button{display:flex;gap:16px;width:240px}
h2{font-size:20px;margin:20px 0 8px}
article{margin-top:20px;padding:12px 20px;width:450px;background:#e5f6f0}
</style></head><body>
<button id="sort">按编号排序并分列</button>
<h2>主栏</h2><section id="main"></section>
<h2>侧栏</h2><section id="aside"></section>
<article hidden><b>物品详情</b> · <output></output></article>
<script>
const items = [{ id: 42, title: '蓝柄伞' }, { id: 17, title: '蓝柄伞' }]
function draw(zone, rows, columns) {
  const list = document.getElementById(zone)
  list.replaceChildren()
  if (columns) list.style.gridTemplateColumns = '240px 240px'
  for (const item of rows) {
    const button = document.createElement('button')
    button.dataset.id = item.id
    const code = document.createElement('span'), title = document.createElement('strong')
    code.textContent = item.id + ' 号'
    title.textContent = item.title
    button.append(code)
    if (columns) {
      const column = document.createElement('div'), label = document.createElement('span')
      label.append(title)
      button.append(label)
      column.append(button)
      list.append(column)
    } else {
      button.append(title)
      list.append(button)
    }
    button.onclick = () => {
      document.querySelector('article').hidden = false
      document.querySelector('output').textContent = (zone === 'main' ? '主栏' : '侧栏') + ' ' + item.id + ' 号'
    }
  }
}
draw('main', items, false)
draw('aside', [items[0]], false)
document.getElementById('sort').onclick = () => {
  draw('main', [...items].sort((a, b) => a.id - b.id), true)
  draw('aside', [items[0]], true)
}
</script></body></html>`

const target = (view: FrameLocator | Page) => view.locator('#main button[data-id="42"] strong')

async function expectOnlyMain42Edited(view: FrameLocator | Page) {
  await expect(target(view)).toHaveText(revised)
  await expect(view.locator('#main button[data-id="17"] strong')).toHaveText(original)
  await expect(view.locator('#aside button[data-id="42"] strong')).toHaveText(original)
  await expect(view.getByText(revised, { exact: true })).toHaveCount(1)
}

async function sortAndOpen(view: FrameLocator | Page) {
  await expectOnlyMain42Edited(view)
  await expect(view.locator('article')).toBeHidden()
  const before = await target(view).boundingBox()
  await view.getByRole('button', { name: '按编号排序并分列' }).click()
  await expect(view.locator('#main button').first()).toHaveAttribute('data-id', '17')
  await expectOnlyMain42Edited(view)
  const after = await target(view).boundingBox()
  if (!before || !after) throw new Error('Main item 42 was not visible before and after sorting')
  expect(after.x - before.x).toBeGreaterThan(150)
  await target(view).click()
  await expect(view.locator('article')).toBeVisible()
  await expect(view.locator('output')).toHaveText('主栏 42 号')
}

async function preparePreviewInput(app: ElectronApplication) {
  // The hidden Windows Electron window needs to submit its iframe's hit-test surface.
  await app.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
  })
}

test('one dynamic title follows its own item through sorting, cold reopen and single-file offline export', async ({}, info) => {
  test.setTimeout(120_000)
  const directory = info.outputDir, workspace = info.outputPath('workspace'), delivery = info.outputPath('delivery')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(delivery)
  writeFileSync(join(workspace, name), source)

  const author = await launchM20({ directory, workspace, profile: info.outputPath('author') })
  try {
    await chooseM20Workspace(author.app, author.page, workspace)
    const editor = await openM23Html(author.page, name), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await expect(preview.locator('strong')).toHaveText([original, original, original])
    await editor.getByRole('button', { name: '编辑', exact: true }).click()
    await preparePreviewInput(author.app)
    await target(preview).dblclick()
    const input = editor.getByRole('textbox', { name: '编辑此处文字', exact: true })
    await input.fill(revised)
    await input.press('Escape')
    await expectOnlyMain42Edited(preview)
    await editor.getByRole('button', { name: '完成编辑', exact: true }).click()
    await sortAndOpen(preview)
    await editor.getByRole('button', { name: '保存', exact: true }).click()
    await expect(editor.locator('.lesson-document-status:visible')).toHaveText('已保存')
  } finally { await closeM23(author.app) }

  const exported = join(delivery, name)
  const cold = await launchM20({ directory, workspace, profile: info.outputPath('cold') })
  try {
    await chooseM20Workspace(cold.app, cold.page, workspace)
    const editor = await openM23Html(cold.page, name), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await expect(target(preview)).toBeVisible()
    await preparePreviewInput(cold.app)
    await sortAndOpen(preview)
    await editor.screenshot({ path: info.outputPath('repeated-cold.png') })
    await cold.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, exported)
    await editor.getByRole('button', { name: '导出离线网页', exact: true }).click()
    await expect(editor.getByRole('status').filter({ hasText: name })).toBeVisible()
    expect(readdirSync(delivery)).toEqual([name])
  } finally { await closeM23(cold.app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const standalone = await browser.newPage({ offline: true })
    await standalone.goto(pathToFileURL(exported).href)
    await sortAndOpen(standalone)
    await standalone.screenshot({ path: info.outputPath('repeated-offline.png') })
  } finally { await browser.close() }
})
