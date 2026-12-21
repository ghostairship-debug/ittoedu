import { expect, test } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { chooseM20Workspace, closeM20, m20OpenFile, m20Snapshot } from '../../helpers/g20M20Harness'
import { filesFixture, launchFiles, openFile, projectFile } from '../../helpers/glxDesktopFiles'

test('T08 the hidden PDF renderer signals readiness, keeps the artwork and cancels the next export before writing', async ({}, info) => {
  test.setTimeout(90_000)
  const fixture = filesFixture(info)
  const filename = join(fixture.workspace, '稿件.glx')
  const pdf = join(fixture.workspace, '阅读稿.pdf'), cancelled = join(fixture.workspace, '取消稿.pdf')
  await projectFile(filename, '讲演')
  const picture = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#0077cc' } }).png().toBuffer()
  const html = `<!doctype html><meta charset="utf-8"><style>@page{size:640px 400px;margin:0}</style>
    <main class="page"><h1>讲演</h1><img src="data:image/png;base64,${picture.toString('base64')}"></main>`
  const { app, page } = await launchFiles(fixture)
  try {
    await chooseM20Workspace(app, page, fixture.workspace)
    await m20OpenFile(page, '稿件.glx', 'course')
    const before = await m20Snapshot(page, filename)
    expect(before).toMatchObject({ revision: 0, undoDepth: 0, dirty: false })
    const windows = await app.evaluate(({ app, dialog, BrowserWindow }, { pdf, cancelled }) => {
      const trace = { visible: [] as boolean[], writes: [] as string[] }
      Reflect.set(globalThis, 'pdfTrace', trace)
      app.on('browser-window-created', (_event, window) => {
        trace.visible.push(window.isVisible())
        window.on('show', () => trace.visible.push(true))
      })
      dialog.showSaveDialog = async () => {
        const filePath = trace.writes.length ? cancelled : pdf
        trace.writes.push(filePath)
        return { canceled: false, filePath }
      }
      return BrowserWindow.getAllWindows().length
    }, { pdf, cancelled })
    const result = await page.evaluate(async html => {
      const api = window.desktopAPI!
      const first = crypto.randomUUID(), second = crypto.randomUUID()
      const prepared: string[] = []
      const stop = api.onPdfExportPrepared!(({ requestId }) => prepared.push(requestId))
      try {
        const saved = await api.exportPdf({ requestId: first, suggestedName: '阅读稿', html })
        const pending = api.exportPdf({ requestId: second, suggestedName: '取消稿', html })
        const accepted = await api.cancelPdfExport!({ requestId: second })
        return { first, prepared, saved, accepted, cancelled: await pending }
      } finally { stop() }
    }, html)
    expect(result.prepared).toEqual([result.first])
    expect(result.saved?.path).toBe(pdf)
    expect(result.accepted).toBe(true)
    expect(result.cancelled).toBeNull()
    expect(existsSync(cancelled)).toBe(false)
    const trace = await app.evaluate(({ BrowserWindow }) => ({
      count: BrowserWindow.getAllWindows().length, ...Reflect.get(globalThis, 'pdfTrace'),
    }))
    expect(trace.count).toBe(windows)
    expect(trace.visible.length).toBeGreaterThan(0)
    expect(trace.visible).not.toContain(true)
    expect(trace.writes).toEqual([pdf])
    const after = await m20Snapshot(page, filename)
    expect(after).toMatchObject({ revision: before!.revision, undoDepth: before!.undoDepth, dirty: false })
    const parsed = await PDFDocument.load(readFileSync(pdf))
    expect(parsed.getPageCount()).toBe(1)
    await openFile({ app, page }, pdf)
    const canvas = page.getByLabel('PDF 第 1 页', { exact: true })
    await expect(canvas).toBeVisible()
    await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
      const pixels = node.getContext('2d')!.getImageData(0, 0, node.width, node.height).data
      let blue = 0
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i]! < 20 && pixels[i + 1]! > 90 && pixels[i + 1]! < 160 && pixels[i + 2]! > 180) blue++
      return blue
    })).toBeGreaterThan(100)
  } finally { await closeM20(app) }
})
