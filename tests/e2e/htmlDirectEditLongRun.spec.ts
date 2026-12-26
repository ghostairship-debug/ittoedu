import { expect, test, type Locator } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { chooseM23Workspace, closeM23, launchM23, m23ReadDocument, m23Snapshot, openM23Html } from './helpers/g20M23Harness'
import { m23Fixture } from './helpers/g20M23Fixtures'

async function history(region: Locator, direction: 'undo' | 'redo') {
  await region.getByRole('button', { name: direction === 'undo' ? '撤销' : '重做', exact: true }).click()
}

test('ordinary HTML position and text properties survive history and save', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'The desktop acceptance uses Windows Electron.')
  test.setTimeout(120_000)
  const fixture = m23Fixture('longrun-directedit')
  const source = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>页面编辑</title>
<style>body{margin:40px;font:20px sans-serif}p{margin:16px 0}</style></head><body>
<p id="first" style="position:relative;left:0px;top:0px;line-height:24px;width:200px">相同文字</p>
<p id="second">相同文字</p><button onclick="this.textContent='已运行'">运行</button></body></html>`
  writeFileSync(fixture.files.lightEdit, source, 'utf8')
  const { app, page } = await launchM23(fixture)
  try {
    await chooseM23Workspace(app, page, fixture.workspace)
    const region = await openM23Html(page, 'light-edit.html')
    const view = region.frameLocator('iframe[title="HTML 预览"]')
    const first = view.locator('#first'), second = view.locator('#second')
    const snapshot = await m23Snapshot(page, fixture.files.lightEdit)
    if (!snapshot) throw new Error('HTML document was not opened')
    const readSource = async () => {
      const document = await m23ReadDocument(page, snapshot.documentId)
      if (document.model.kind !== 'text') throw new Error('Expected a text document')
      return document.model.source
    }
    await region.getByRole('button', { name: '编辑', exact: true }).click()
    await app.evaluate(async ({ BrowserWindow }) => {
      await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
    })
    const initial = await first.boundingBox()
    if (!initial) throw new Error('First paragraph is not visible')
    await page.mouse.move(initial.x + 12, initial.y + 12)
    await page.mouse.down()
    await page.mouse.move(initial.x + 72, initial.y + 32, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await first.boundingBox())?.x ?? 0).toBeCloseTo(initial.x + 60, 0)
    await expect.poll(readSource).not.toBe(source)
    const moved = await readSource()
    await expect(second).toHaveText('相同文字')
    await first.click()
    // The selection toolbar is portaled to the document body.
    await page.getByRole('button', { name: '更多文字属性', exact: true }).click()
    const lineHeight = page.getByLabel('HTML 行距', { exact: true })
    await lineHeight.fill('2')
    await page.getByRole('button', { name: '应用属性', exact: true }).click()
    await expect.poll(() => first.evaluate(node => getComputedStyle(node).lineHeight)).toBe('40px')
    await expect.poll(readSource).not.toBe(moved)
    const styled = await readSource()
    await first.click()
    await history(region, 'undo')
    await expect.poll(readSource).toBe(moved)
    await history(region, 'undo')
    await expect.poll(readSource).toBe(source)
    await expect.poll(async () => (await first.boundingBox())?.x ?? 0).toBeCloseTo(initial.x, 0)
    await history(region, 'redo')
    await expect.poll(readSource).toBe(moved)
    await history(region, 'redo')
    await expect.poll(readSource).toBe(styled)
    await expect(second).toHaveText('相同文字')
    expect(readFileSync(fixture.files.lightEdit, 'utf8')).toBe(source)
    await region.getByRole('button', { name: '完成编辑', exact: true }).click()
    await region.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => readFileSync(fixture.files.lightEdit, 'utf8')).toBe(styled)
    await region.screenshot({ path: info.outputPath('saved-preview.png') })
    writeFileSync(info.outputPath('facts.json'), JSON.stringify({ initial, moved, styled, saved: true }, null, 2))
  } finally { await closeM23(app) }
})
