import { join } from 'node:path'
import { createRef } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { onTestFinished, vi } from 'vitest'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { GlxWorkspace } from '../../src/renderer/glx/GlxWorkspace'
import type { LessonDocumentEditorHandle } from '../../src/renderer/lessonWorkspace/controller/useDocumentTabsController'
import type { DocumentHostAPI } from '../../src/shared/workbench/desktop'
import { glxProjectGateway } from './glxProjectGateway'

export async function mountGlxWorkspace() {
  // Node's structuredClone returns host-realm bytes even in jsdom.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }
  vi.stubGlobal('Uint8Array', Object.getPrototypeOf(Buffer))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const h = await glxProjectGateway({ 'notes.html': '<main>讲义</main>' })
  const { host, documentId } = h
  const filename = join(h.root, '原稿.glx')
  await host.saveGlx(documentId, filename)
  const saveWithDialog = vi.fn((id: string) => host.saveGlx(id))
  const closeWithDialog = vi.fn(async () => true)
  const unexpected = async (): Promise<never> => { throw Error('不能绕过工作区的关闭确认') }
  const api: DocumentHostAPI = { ...host.internalAPI, saveWithDialog, closeWithDialog,
    close: unexpected, discardRecovery: unexpected, subscribe: host.subscribeEvents.bind(host) }
  const glx = (input: { type: string }) => input.type === 'preview'
    ? Promise.resolve('about:blank') : operateGlx(host, {} as Electron.BrowserWindow, input)
  vi.stubGlobal('desktopAPI', { glx })
  const ref = createRef<LessonDocumentEditorHandle>()
  const dirty = vi.fn()
  const view = render(<GlxWorkspace ref={ref} api={api} documentId={documentId} active onDirtyChange={dirty} />)
  onTestFinished(() => view.unmount())
  await screen.findByText('编辑本页')
  const open = async () => {
    fireEvent.click(screen.getByText('编辑本页'))
    const input = await screen.findByLabelText('原件源码') as HTMLTextAreaElement
    input.focus()
    return input
  }
  return { ...h, ref, api, dirty, filename, saveWithDialog, closeWithDialog, open }
}
