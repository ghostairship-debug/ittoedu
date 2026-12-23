import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LessonWorkspaceShell } from '../../src/renderer/lessonWorkspace/LessonWorkspaceShell'
import type { GlxDesktopRequest } from '../../src/shared/workbench/glxDesktop'

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

async function startImport() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const path = 'C:/作品/课堂.ppt'
  let finish!: (value: { documentId: string } | null) => void
  const pending = new Promise<{ documentId: string } | null>(resolve => { finish = resolve })
  const glx = vi.fn(async (request: GlxDesktopRequest) => {
    if (request.type === 'pick-original') return path
    if (request.type === 'import') return pending
    throw new Error('Unexpected operation ' + request.type)
  })
  const legacyPpt = vi.fn(async () => { await pending; return null })
  const close = vi.fn(async () => {})
  vi.stubGlobal('desktopAPI', { glx, legacyPpt, documents: { close } })
  const view = render(<LessonWorkspaceShell lessonOperation={async () => ({ recent: [] })}
    documentPort={{ openDocument: vi.fn(), watchDocument: () => () => {}, saveDocument: vi.fn() }} />)
  const home = within(screen.getByRole('region', { name: '没有打开的文件' }))
  const open = home.getByRole('button', { name: '用已有文件新建果铃工程' })
  fireEvent.click(open)
  await waitFor(() => expect(glx).toHaveBeenCalledWith({ type: 'import', source: { path } }))
  expect(glx).toHaveBeenCalledTimes(2)
  expect(legacyPpt).not.toHaveBeenCalled()
  return { open, legacyPpt, close, finish, view }
}

it('selects a legacy PPT once and keeps import disabled until Main finishes cancellation', async () => {
  const { open, legacyPpt, close, finish } = await startImport()
  fireEvent.click(screen.getByRole('button', { name: '取消导入' }))
  expect(legacyPpt).toHaveBeenCalledExactlyOnceWith({ operation: 'cancel' })
  expect(open).toBeDisabled()
  await act(async () => finish(null))
  expect(open).toBeEnabled()
  expect(close).not.toHaveBeenCalled()
  expect(screen.queryByRole('tab', { name: /\.glx/ })).toBeNull()
})

it('cancels a pending legacy conversion on unmount and closes a late project instead of opening it', async () => {
  const { view, legacyPpt, close, finish } = await startImport()
  view.unmount()
  expect(legacyPpt).toHaveBeenCalledExactlyOnceWith({ operation: 'cancel' })
  await act(async () => finish({ documentId: 'late' }))
  expect(close).toHaveBeenCalledExactlyOnceWith('late', true)
})
