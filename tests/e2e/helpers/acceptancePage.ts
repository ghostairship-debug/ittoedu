import type { ElectronApplication, Page } from '@playwright/test'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { sourceResourceFiles } from '../../../src/main/workbench/documentSourceResources'

interface DeliveryStep {
  ok: boolean
  path: string
  elapsedMs: number
  error?: string
  message?: string
}

async function deliver(path: string, action: () => Promise<string | void>): Promise<DeliveryStep> {
  const started = Date.now()
  try {
    const message = await action()
    return { ok: true, path, elapsedMs: Date.now() - started, ...(message && { message }) }
  } catch (error) {
    return { ok: false, path, elapsedMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function exportOffline(app: ElectronApplication, page: Page, name: string, destination: string) {
  const editor = page.getByRole('region', { name: `教学文档 ${name}`, exact: true })
  const close = editor.getByRole('button', { name: '关闭导出提示', exact: true })
  if (await close.isVisible()) await close.click()
  const restore = await app.evaluateHandle(({ dialog }, filePath) => {
    const original = dialog.showSaveDialog
    dialog.showSaveDialog = async (...args: [Electron.BaseWindow, Electron.SaveDialogOptions] | [Electron.SaveDialogOptions]) => {
      const options = args.length === 1 ? args[0] : args[1]
      if (options.title === '导出离线网页') return { canceled: false, filePath }
      return Reflect.apply(original, dialog, args)
    }
    return () => { dialog.showSaveDialog = original }
  }, destination)
  try {
    await editor.getByRole('button', { name: '导出离线网页', exact: true }).click({ timeout: 15_000 })
    const notice = editor.locator('[role="status"], [role="alert"]').filter({ has: page.getByRole('button', { name: '关闭导出提示', exact: true }) })
    await notice.waitFor({ state: 'visible', timeout: 60_000 })
    const message = await notice.innerText()
    if (await notice.getAttribute('role') === 'alert') throw new Error(message)
    if (!message.includes(destination) || !(await stat(destination)).size) throw new Error(`未确认离线文件写入。\n${message}`)
    return message
  } finally {
    await restore.evaluate(reset => reset())
    await restore.dispose()
  }
}

/** Preserve the actual untitled draft without rebinding it, even if portable export fails. */
export async function deliverAcceptancePage(app: ElectronApplication, page: Page, documentId: string, dir: string) {
  const started = Date.now()
  const entry = resolve(dir, 'source', 'index.html')
  const destination = resolve(dir, 'offline.html')
  const draft = page.evaluate(async id => {
    const { model, binding } = await window.desktopAPI.documents!.read(id)
    if (binding.kind !== 'untitled' || model.kind !== 'text' || !/\.html?$/i.test(binding.suggestedName))
      throw new Error('目标不是未命名的 HTML 草稿。')
    return { name: binding.suggestedName, source: model.source, resources: model.resources }
  }, documentId)
  const source = await deliver(entry, async () => {
    const { source, resources } = await draft
    await mkdir(dirname(entry), { recursive: true })
    await writeFile(entry, source, { flag: 'wx' })
    for (const [relative, bytes] of sourceResourceFiles(resources)) {
      const file = join(dirname(entry), relative)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, bytes, { flag: 'wx' })
    }
  })
  const offline = await deliver(destination, async () => exportOffline(app, page, (await draft).name, destination))
  return { ok: source.ok && offline.ok, elapsedMs: Date.now() - started, source, offline }
}
