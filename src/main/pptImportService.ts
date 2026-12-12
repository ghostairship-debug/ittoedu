import { app, dialog, type BrowserWindow } from 'electron'
import path from 'node:path'
import { z } from 'zod'
import { promises as fs } from 'node:fs'
import { resaveLegacyPpt } from './pptResave'
import { convertLegacyOffice } from './workbench/office/legacyImport'
import { wordLayoutRuntime } from './workbench/officePreviewDesktopService'
import type { LegacyPptImportResult } from '../shared/ipcTypes'

const requestSchema = z.object({ operation: z.enum(['select', 'select-presentation', 'cancel']) }).strict()
const active = new Map<number, { controller: AbortController; completion: Promise<void> }>()
export async function operateLegacyPpt(window: BrowserWindow, request: unknown): Promise<LegacyPptImportResult | null> {
  const input = requestSchema.parse(request)
  if (input.operation === 'cancel') {
    const pending = active.get(window.id)
    pending?.controller.abort()
    await pending?.completion
    return null
  }
  if (active.has(window.id)) throw new Error('当前正在转换 PPT，请先取消')
  const controller = new AbortController()
  let complete!: () => void
  const pending = { controller, completion: new Promise<void>(resolve => { complete = resolve }) }
  active.set(window.id, pending)
  const abort = () => controller.abort()
  window.once('closed', abort)
  try {
    const includeModern = input.operation === 'select-presentation'
    const selected = await dialog.showOpenDialog(window, { title: includeModern ? '导入演示文稿' : '选择旧版 PPT',
      filters: [{ name: 'PowerPoint', extensions: includeModern ? ['pptx', 'ppt'] : ['ppt'] }], properties: ['openFile'] })
    if (selected.canceled || !selected.filePaths[0] || controller.signal.aborted) return null
    const source = selected.filePaths[0]
    const bytes = includeModern && /\.pptx$/i.test(source)
      ? new Uint8Array(await fs.readFile(source, { signal: controller.signal }))
      : await resaveLegacyPpt(source, path.join(app.getPath('temp'), 'ittoedu-ppt-import'), { signal: controller.signal }).catch(error => {
        controller.signal.throwIfAborted()
        if (error?.code !== 'PPT_UNAVAILABLE') throw error
        return convertLegacyOffice(source, 'ppt', path.join(app.getPath('temp'), 'ittoedu-ppt-import'), wordLayoutRuntime(), controller.signal)
      })
    return controller.signal.aborted ? null : { name: path.basename(source, path.extname(source)) + '.pptx', bytes }
  } catch (error) {
    if (controller.signal.aborted) return null
    throw error
  } finally {
    if (active.get(window.id) === pending) active.delete(window.id)
    window.removeListener('closed', abort)
    complete()
  }
}
