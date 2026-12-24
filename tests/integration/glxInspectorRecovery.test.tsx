// @vitest-environment node
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { createRef } from 'react'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { GlxInspector, type GlxInspectorHandle } from '../../src/renderer/glx/GlxInspector'
import { testDocumentHosts } from '../helpers/closeTestDocuments'

vi.mock('electron', () => ({ app: {}, dialog: {} }))

it('纸桥工程半个数字随文档恢复，修正保存后冷开不再残留', async () => {
  const root = await mkdtemp(join(tmpdir(), 'glx-field-')), hosts = testDocumentHosts()
  const filename = join(root, '课堂.glx')
  await copyFile('creative-reference/samples/纸桥实验室.glx', filename)
  const { window } = new JSDOM('<!DOCTYPE html>')
  for (const key of ['window', 'document', 'Node', 'HTMLElement', 'HTMLInputElement', 'FormData', 'XMLSerializer'] as const)
    vi.stubGlobal(key, window[key])
  const { render, cleanup, fireEvent, act } = await import('@testing-library/react/pure')
  onTestFinished(async () => {
    cleanup(); window.close(); vi.unstubAllGlobals()
    await hosts.close()
    if (dirname(root) === resolve(tmpdir())) await rm(root, { recursive: true, force: true })
  })
  const coldHost = () => hosts.track(new DocumentHostService(join(root, 'journal')))
  async function open() {
    const host = coldHost(), api = host.internalAPI
    const { documentId, epoch, revision: baseRevision, model } = await host.open(filename)
    const project = modelToProjectData(model)
    const block = project.canvas.blocks.find(b => !b.locked && !b.hidden)!
    const ref = createRef<GlxInspectorHandle>()
    const ui = render(<GlxInspector ref={ref} project={project} pageId={block.pageId} selected={[block.id]}
      recovery={{ documentId, epoch, api }} onSelect={vi.fn()} onOpen={vi.fn()} onCamera={vi.fn()} onState={vi.fn()}
      onError={vi.fn()} onEdit={async operations => {
        await operateGlx(host, {} as Electron.BrowserWindow, { type: 'project', documentId, epoch, baseRevision, operations })
      }} />)
    const width = () => ui.getByLabelText('对象宽') as HTMLInputElement
    return { host, api, documentId, block, width, ui, flush: () => ref.current!.flush() }
  }
  const first = await open()
  fireEvent.change(first.width(), { target: { value: '-' } })
  await act(async () => { expect(await first.flush()).toBe(false) })
  expect((await first.api.readAuthoringDrafts(first.documentId))?.properties).toHaveLength(1)
  first.ui.unmount()
  await first.host.operate({ type: 'close', documentId: first.documentId, discardDirty: false })
  const next = await open()
  await next.ui.findByText(/已恢复上次位置与尺寸/)
  expect(next.width().value).toBe('-')
  expect((await next.api.read(next.documentId)).undoDepth).toBe(0)
  const width = first.block.frame.w + 41
  fireEvent.change(next.width(), { target: { value: String(width) } })
  await act(async () => { expect(await next.flush()).toBe(true) })
  await next.host.saveGlx(next.documentId)
  next.ui.unmount()
  await next.host.operate({ type: 'close', documentId: next.documentId, discardDirty: false })
  const final = coldHost(), opened = await final.open(filename)
  expect(modelToProjectData(opened.model).canvas.blocks.find(b => b.id === first.block.id)?.frame.w).toBe(width)
  expect(await final.readAuthoringDrafts(opened.documentId)).toBeNull()
})
