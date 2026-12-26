import { chromium, expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chooseM20Workspace, launchM20, m20OpenFile, m20Snapshot, m20VisibleTextEditor } from './helpers/g20M20Harness'
import { closeM23, openM23Html } from './helpers/g20M23Harness'

const html = '<!doctype html><html lang="en"><meta charset="utf-8"><body><button>Calculate</button><output></output><script type="module" src="./main.js"></script></body></html>'
const main = `import { base } from './rules.js';\nconst count = 3;\ndocument.querySelector('button').onclick = () => { document.querySelector('output').textContent = String(base * count) };\ndocument.body.dataset.calculation = String(base * count);\n`
const rules = 'export const base = 12;\n'
const newMain = main.replace('count = 3', 'count = 4')
const newRules = rules.replace('12', '15')

async function submitSurface(app: ElectronApplication) {
  await app.evaluate(async ({ BrowserWindow }) => {
    await BrowserWindow.getAllWindows()[0]!.webContents.capturePage(undefined, { stayHidden: false, stayAwake: true })
  })
}

test('opened dependent scripts retain both unsaved edits through reload, save, cold open and offline delivery', async ({}, info) => {
  test.setTimeout(150_000)
  const directory = info.outputDir, workspace = info.outputPath('workspace'), delivery = info.outputPath('delivery')
  mkdirSync(workspace, { recursive: true }); mkdirSync(delivery)
  for (const [name, text] of Object.entries({ 'index.html': html, 'main.js': main, 'rules.js': rules })) writeFileSync(join(workspace, name), text)
  const author = await launchM20({ directory, workspace, profile: info.outputPath('author') }, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  try {
    const { app, page } = author
    await page.evaluate(() => {
      const state = window as typeof window & { crossfileEvents?: unknown[] }
      state.crossfileEvents = []
      window.desktopAPI.documents!.subscribe(event => {
        if (event.type === 'closed') return
        const head = event.type === 'changed' ? event.snapshot : event.head
        if (head.binding.kind === 'file' && /[\\/](main|rules)\.js$/.test(head.binding.path))
          state.crossfileEvents!.push({ type: event.type, id: head.documentId, epoch: head.epoch,
            revision: head.revision, sequence: head.sequence, dirty: head.dirty, saving: head.saving, saveError: head.saveError })
      })
    })
    const diagnostics: string[] = []
    page.on('console', message => { if (message.type() === 'error') diagnostics.push(message.text()) })
    page.on('pageerror', error => diagnostics.push(error.message))
    page.on('response', response => { if (response.status() >= 400) diagnostics.push(`${response.status()} ${response.url()}`) })
    await chooseM20Workspace(app, page, workspace)
    const editor = await openM23Html(page, 'index.html')
    const preview = editor.frameLocator('iframe[title="HTML 预览"]')
    const clickCalculate = async (value: string) => {
      try { await expect(preview.locator('body')).toHaveAttribute('data-calculation', value) }
      catch (error) { writeFileSync(info.outputPath('diagnostics.json'), JSON.stringify({ diagnostics, frames: page.frames().map(frame => frame.url()) }, null, 2)); throw error }
      await submitSurface(app)
      await preview.getByRole('button', { name: 'Calculate' }).click()
      await expect(preview.locator('output')).toHaveText(value)
    }
    await clickCalculate('36')
    const editSource = async (name: string, source: string) => {
      await m20OpenFile(page, name, 'text')
      const field = m20VisibleTextEditor(page)
      await field.click(); await page.keyboard.press('Control+a'); await page.keyboard.insertText(source)
      await expect.poll(async () => (await m20Snapshot(page, join(workspace, name)))?.model).toMatchObject({ kind: 'text', source })
      await expect.poll(async () => (await m20Snapshot(page, join(workspace, name)))?.dirty).toBe(true)
    }
    await editSource('rules.js', newRules)
    await editSource('main.js', newMain)
    expect(readFileSync(join(workspace, 'rules.js'), 'utf8')).toBe(rules)
    expect(readFileSync(join(workspace, 'main.js'), 'utf8')).toBe(main)
    await page.locator('.workspace-document-tabs').getByRole('tab', { name: /^index\.html/ }).click()
    const button = (name: string): Locator => editor.getByRole('button', { name, exact: true })
    if (await button('刷新预览').isVisible()) await button('刷新预览').click()
    else {
      await editor.getByLabel('预览更多操作', { exact: true }).click()
      await button('重新加载预览').click()
    }
    await clickCalculate('60')
    await editor.screenshot({ path: info.outputPath('current-draft.png') })
    await button('保存网页和脚本').click()
    await expect.poll(() => readFileSync(join(workspace, 'rules.js'), 'utf8')).toBe(newRules)
    await expect.poll(() => readFileSync(join(workspace, 'main.js'), 'utf8')).toBe(newMain)
    try { await expect(editor.locator('.lesson-document-status:visible')).toHaveText('已保存') }
    finally {
      const events = await page.evaluate(() => (window as typeof window & { crossfileEvents?: unknown[] }).crossfileEvents)
      const snapshots = await page.evaluate(async () => (await window.desktopAPI.documents!.list())
        .filter(doc => doc.binding.kind === 'file' && /[\\/](main|rules)\.js$/.test(doc.binding.path))
        .map(({ documentId, epoch, revision, sequence, dirty, saving, saveError }) => ({ documentId, epoch, revision, sequence, dirty, saving, saveError })))
      writeFileSync(info.outputPath('save-events.json'), JSON.stringify({ events, snapshots }, null, 2))
    }
  } finally { await closeM23(author.app) }

  const cold = await launchM20({ directory, workspace, profile: info.outputPath('cold') }, { runtimeRoot: process.env.GUOLING_E2E_RUNTIME_ROOT })
  const output = join(delivery, 'offline.html')
  try {
    await chooseM20Workspace(cold.app, cold.page, workspace)
    const editor = await openM23Html(cold.page, 'index.html'), preview = editor.frameLocator('iframe[title="HTML 预览"]')
    await submitSurface(cold.app)
    await preview.getByRole('button', { name: 'Calculate' }).click()
    await expect(preview.locator('output')).toHaveText('60')
    await cold.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, output)
    await editor.getByRole('button', { name: '导出离线网页', exact: true }).click()
    await expect(editor.getByRole('status').filter({ hasText: 'offline.html' })).toBeVisible()
    expect(readdirSync(delivery)).toEqual(['offline.html'])
  } finally { await closeM23(cold.app) }

  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ offline: true }), external: string[] = [], errors: string[] = []
    const url = pathToFileURL(output).href
    page.on('request', request => { if (request.url() !== url && /^(file|https?):/.test(request.url())) external.push(request.url()) })
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await page.getByRole('button', { name: 'Calculate' }).click()
    await expect(page.locator('output')).toHaveText('60')
    expect(external).toEqual([]); expect(errors).toEqual([])
    await page.screenshot({ path: info.outputPath('offline.png') })
    writeFileSync(info.outputPath('receipt.json'), JSON.stringify({ result: 'passed', initial: 36, unsavedPreview: 60, coldPreview: 60, offline: 60, external, errors }, null, 2))
  } finally { await browser.close() }
})
