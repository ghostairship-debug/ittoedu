import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { closeSelectionApp, launchSelectionApp, openSelectionFile, readSelectionDocument } from './helpers/g20SelectionHarness'

const root = resolve(__dirname, '../..')
const web = (title: string) => `<!doctype html><meta charset="utf-8"><h1>${title}</h1>
<img alt="原图" src="photo.png"><img alt="示意图" src="diagram.svg">
<button>查看说明</button><output></output>
<script>document.querySelector('button').onclick = () => { document.querySelector('output').textContent = '已展开' }</script>`

type SaveDialogState = { calls: number; finish?: (value: { canceled: boolean; filePath: string }) => void }
type DialogGlobal = typeof globalThis & { __m13Save: SaveDialogState }

test('M13 GLX delivery preserves the old file on cancel, rejects a stale export and retries the current draft offline', async ({}, info) => {
  test.setTimeout(150000)
  const output = join(process.env.AI_SCRATCH ?? join(root, 'output'), 'g20/b01/export-preservation')
  mkdirSync(output, { recursive: true })
  const directory = mkdtempSync(join(output, 'run-')), workspace = join(directory, 'workspace'); mkdirSync(workspace)
  const course = join(workspace, '导出保全.glx'), original = join(directory, 'delivery.html')
  const filename = join(directory, 'revised.html')
  writeFileSync(course, await createGlxBytes(createGlxModel({ title: '导出保全', files: {
    'index.html': Buffer.from(web('磁盘初稿')),
    'photo.png': readFileSync(join(root, 'tests/fixtures/g20M17/local-media.png')),
    'diagram.svg': readFileSync(join(root, 'tests/fixtures/r18CommonTasks/materials/parabola-red.svg')),
  } })))
  writeFileSync(original, '原有完整正式文件')
  const app = await launchSelectionApp(directory)
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000)
    await app.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }) }, workspace)
    await page.getByLabel('切换工作空间', { exact: true }).click()
    await page.getByRole('button', { name: '选择其他工作空间文件夹…', exact: true }).click()
    const { documentId } = await openSelectionFile(page, workspace, '导出保全.glx')
    const editor = page.locator('.glx-workspace[data-active="true"]')
    const heading = editor.frameLocator('.glx-surface-page iframe.glx-frame').locator('h1')
    await expect(heading).toHaveText('磁盘初稿')
    await app.evaluate(({ dialog }) => {
      const state: SaveDialogState = { calls: 0 }
      ;(globalThis as DialogGlobal).__m13Save = state
      dialog.showSaveDialog = async () => { state.calls++; return new Promise(resolve => { state.finish = resolve }) }
    })
    await editor.locator('.glx-actions').getByRole('button', { name: '交付', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '交付中心' })
    await expect(dialog.getByLabel('安全档')).toBeChecked()
    const publish = dialog.getByRole('button', { name: '导出网页', exact: true })
    const begin = async (call: number) => {
      await publish.click()
      await expect.poll(() => app.evaluate(() => (globalThis as DialogGlobal).__m13Save.calls)).toBe(call)
    }
    const rename = (title: string) => page.evaluate(async ({ documentId, source }) => {
      const snapshot = await window.desktopAPI.documents!.read(documentId)
      return window.desktopAPI.glx!({ type: 'source', documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        path: 'index.html', source })
    }, { documentId, source: web(title) })

    await begin(1)
    const first = '取消后保留的新稿 r1', second = '等待保存时继续编辑 r2'
    const r1 = await rename(first)
    await app.evaluate(() => (globalThis as DialogGlobal).__m13Save.finish!({ canceled: true, filePath: '' }))
    await expect(publish).toBeEnabled()
    await expect(heading).toHaveText(first)
    expect(readFileSync(original, 'utf8')).toBe('原有完整正式文件')

    await begin(2)
    const r2 = await rename(second)
    await app.evaluate(({}, path) => (globalThis as DialogGlobal).__m13Save.finish!({ canceled: false, filePath: path }), filename)
    const message = dialog.getByRole('alert')
    await expect(message).toContainText('当前工程已变化，请重新选择导出内容')
    const staleReason = await message.innerText()
    await expect(publish).toBeEnabled()
    expect(readFileSync(original, 'utf8')).toBe('原有完整正式文件')
    expect(existsSync(filename)).toBe(false)
    await expect(heading).toHaveText(second)
    await begin(3)
    await app.evaluate(({}, path) => (globalThis as DialogGlobal).__m13Save.finish!({ canceled: false, filePath: path }), filename)
    await expect(dialog.getByRole('status')).toContainText(filename, { timeout: 30_000 })
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    await expect(heading).toHaveText(second)
    expect(r2.revision).toBe(r1.revision + 1)
    expect(await readSelectionDocument(page, documentId)).toMatchObject({ dirty: true, revision: r2.revision })

    const browser = await launchTestChromium()
    try {
      const player = await browser.newPage({ offline: true })
      await player.goto(pathToFileURL(filename).href)
      await expect(player.locator('h1')).toHaveText(second)
      await expect(player.locator('body')).not.toContainText(first)
      await expect.poll(() => player.evaluate(() => [...document.images].filter(image => image.complete && image.naturalWidth > 0).length)).toBe(2)
      await player.getByRole('button', { name: '查看说明' }).click()
      await expect(player.locator('output')).toHaveText('已展开')
      await player.screenshot({ path: join(directory, 'standalone.png'), fullPage: true })
    } finally { await browser.close() }

    const evidence = join(directory, 'evidence.json')
    writeFileSync(evidence, JSON.stringify({ format: 'offline-portable single HTML', rejectedRevision: r1.revision, staleReason, generatedRevision: r2.revision,
      cancellationPreservedOriginal: true, loadedImages: 2, offlineInteraction: true, htmlBytes: readFileSync(filename).length }, null, 2))
    await info.attach('export-preservation', { path: evidence, contentType: 'application/json' })
  } catch (error) { await app.windows()[0]?.screenshot({ path: join(directory, 'failure.png'), fullPage: true }).catch(() => undefined); throw error }
  finally { await closeSelectionApp(app) }
})
