// @vitest-environment node
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { unzipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { exportGlxOriginal, exportGlxReader, prepareGlxReader } from '../../src/main/workbench/glx/GlxDelivery'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectModel } from '../helpers/glxOfficeSession'
import { block, programSession } from '../helpers/glxProgramSession'

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))
vi.mock('electron', () => ({ dialog, app: {} }))

const path = 'index.html'
const original = '<p>当前课堂</p><img src="图示.png">'
const deliver = async (h: Awaited<ReturnType<typeof programSession>>) =>
  operateGlx(h.host, {} as BrowserWindow, { type: 'deliver', documentId: h.documentId, epoch: h.epoch,
    baseRevision: h.session.revision, request: { type: 'reader', profile: 'safe' } })

it('keeps the suggested reader path and output bound to the chosen GLX when another document opens', async () => {
  const h = await programSession({ [path]: '<p>甲班</p>' })
  dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true })
  expect(await deliver(h)).toBeNull()
  expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: '原件联动.html' }))
  await h.save('第一课.甲班.glx')
  const destination = join(h.root, '第一课.甲班.html')
  dialog.showSaveDialog.mockImplementationOnce(async () => {
    const other = await h.host.createGlx(projectModel({ [path]: '<p>乙班</p>' }))
    await h.host.saveGlx(other.documentId, join(h.root, '乙班.glx'))
    return { canceled: false, filePath: destination }
  })
  expect(await deliver(h)).toMatchObject({ path: destination })
  expect(dialog.showSaveDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ defaultPath: destination }))
  const output = await readFile(destination, 'utf8')
  expect(output).toContain('甲班')
  expect(output).not.toContain('乙班')
})

it('does not silently switch to a newer draft while the native save dialog is open', async () => {
  const h = await programSession({ [path]: '<p>原稿</p>' })
  const before = h.owner.read(), destination = join(h.root, '未确认.html')
  dialog.showSaveDialog.mockImplementationOnce(async () => {
    await h.author(path, '原稿', '新稿')
    return { canceled: false, filePath: destination }
  })
  await expect(deliver(h)).rejects.toThrow('工程已变化')
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(exportGlxOriginal(h.owner, before, path, destination)).rejects.toThrow('工程已变化')
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(h.snapshot().files[path]).toBe('<p>新稿</p>')
})

it.each(['html', 'zip'])('exports the captured %s content and image bytes, with no partial output on cancellation', async extension => {
  const png = await readFile('tests/fixtures/g20M17/local-media.png')
  const h = await programSession({ [path]: original, '图示.png': png })
  const destination = join(h.root, '课堂.' + extension)
  const snapshot = h.owner.read()
  const controller = new AbortController()
  controller.abort()
  await expect(exportGlxReader(h.owner, snapshot, destination, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  await exportGlxReader(h.owner, snapshot, destination, {})
  const bytes = await readFile(destination)
  const text = new TextDecoder().decode(extension === 'html' ? bytes : unzipSync(bytes)['index.html'])
  expect(text).toContain('当前课堂')
  expect(text).toContain('data:image/png;base64,' + png.toString('base64'))
  expect(h.owner.read().undoDepth).toBe(0)
})

it.each(['cancel', 'change'])('halts publication on %s while rendering the captured Office original', async mode => {
  const doc = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: '文稿原文' }] })
  const h = await programSession({ [path]: '<p>原稿</p>', '讲义.docx': doc.bytes })
  await h.project([{ op: 'block.place', block: block('notice', '讲义.docx') }])
  const destination = join(h.root, '讲义.html')
  let release!: () => void, enter!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const started = new Promise<void>(resolve => { enter = resolve })
  const controller = new AbortController()
  const snapshot = h.owner.read()
  const pending = exportGlxReader(h.owner, snapshot, destination, { signal: controller.signal,
    async renderOffice(name, bytes) {
      enter()
      await held
      expect(name).toBe('讲义.docx')
      const doc = inspectOfficeContent(bytes, 'docx')
      if (doc.format !== 'docx') throw new Error('缺少讲义')
      return '<p>' + doc.paragraphs[0].text + '</p>'
    },
  })
  await started
  if (mode === 'cancel') controller.abort()
  else await h.author(path, '原稿', '新稿')
  release()
  if (mode === 'cancel') await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  else await expect(pending).rejects.toThrow('工程已变化')
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  const current = await prepareGlxReader(h.owner, h.owner.read(), { renderOffice: async () => '<p>文稿原文</p>' })
  expect(new TextDecoder().decode(current.bytes)).toContain(mode === 'cancel' ? '原稿' : '新稿')
})

it('keeps a warning until the last reference to the external resource is removed', async () => {
  const remote = '<img src="https://example.invalid/card.png">'
  const h = await programSession({ [path]: '<p>诊断</p>' + remote + remote })
  const warnings = async () => (await prepareGlxReader(h.owner, h.owner.read(), {})).warnings(false).join(' ')
  expect(await warnings()).toContain('example.invalid')
  await h.author(path, remote, '')
  expect(await warnings()).toContain('example.invalid')
  await h.author(path, remote, '')
  expect(await warnings()).toBe('')
})
