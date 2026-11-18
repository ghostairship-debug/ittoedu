import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CourseEditorFrame, CourseNavigationToolbarHost } from '../../src/renderer/documents/CourseEditorChromeContext'
import { CourseNavigationControls } from '../../src/renderer/ui/workspaces/CourseNavigationControls'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => { cleanup(); vi.restoreAllMocks(); for (const close of cleanups.splice(0).reverse()) await close() })

async function fixture() {
  const host = await createCourseDocumentHost()
  cleanups.push(() => host.dispose())
  const gateway = new DocumentToolGateway(host.registry, [host.driver], () => crypto.randomUUID())
  const documentId = host.read().documentId, session = host.registry.get(documentId)
  const grant = (runId: string) => ({ runId, actor: 'agent' as const, holdHumanEditing: true,
    documents: [{ documentId, writable: [{ kind: 'document' as const }] }] })
  cleanups.push(async () => { await gateway.stop('production'); await gateway.stop('failed') })
  return { host, gateway, session, grant }
}

it('projects live generation into the same mounted canvas and navigation slot without a banner or inert editor', async () => {
  const { host, gateway, session, grant } = await fixture()
  await host.editTitle('已有人类修改')
  const before = session.read()
  const navigate = vi.fn(async () => true), beforeNavigate = vi.fn(async () => true)
  function View() {
    const view = useSyncExternalStore(host.bridge.subscribe, host.bridge.read)
    return <CourseEditorFrame lightTools={null} readOnly={view.snapshot?.humanEditingBlocked}>
      <CourseNavigationToolbarHost mode="deep" />
      <CourseNavigationControls canvasMode={view.snapshot?.humanEditingBlocked ? 'run' : 'edit'} onCanvasModeChange={() => {}}
        navigation={{ execute: navigate, subscribe: () => () => {}, read: () => ({}) } as unknown as import('../../src/shared/teacherControllerViewportGeometry').TeacherControllerDisplayPort} beforeNavigate={beforeNavigate} report={() => {}} />
      <input aria-label="保留中的输入" defaultValue="未提交文字" />
    </CourseEditorFrame>
  }
  render(<View />)
  const input = screen.getByLabelText('保留中的输入')
  fireEvent.change(input, { target: { value: '仍需保留的原稿' } })
  await act(async () => { await gateway.beginRun(grant('production')) })
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(true)
  expect(session.read().revision).toBe(before.revision)
  expect(input.closest('[inert]')).toBeNull()
  expect(input.closest('.course-editor-frame')).toHaveClass('course-editor-frame--generating')
  expect(screen.getByText('生成中 · 只读预览').closest('.canvas-mode-switch')).not.toBeNull()
  expect(screen.queryByRole('button', { name: /^编辑$/ })).toBeNull()
  expect(screen.queryByRole('button', { name: '预览当前进度' })).toBeNull()
  await expect(host.editTitle('禁止提交')).rejects.toThrow('AI 正在生成')
  await expect(host.bridge.undo()).rejects.toThrow('AI 正在生成')
  expect(session.read().revision).toBe(before.revision)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '下一步' })) })
  expect(navigate).toHaveBeenCalledWith({ type: 'step.next' })
  expect(beforeNavigate).not.toHaveBeenCalled()
  await act(async () => { await gateway.stop('production') })
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(false)
  expect(input.closest('[inert]')).toBeNull()
  expect(screen.getByLabelText('保留中的输入')).toBe(input)
  expect(input).toHaveValue('仍需保留的原稿')
  await act(async () => { await host.editTitle('恢复编辑') })
  expect(session.read()).toMatchObject({ revision: before.revision + 1, model: { project: { title: '恢复编辑' } } })
})

it('forces only the guarded document into run and restores the original mode after actual writer settlement', async () => {
  const { host, gateway, session, grant } = await fixture()
  await useEditorStore.getState().connectCourseDocuments(host.api)
  cleanups.push(() => useEditorStore.getState().courseBridge.dispose())
  useEditorStore.setState({ canvasMode: 'edit' })
  const before = session.read()
  await gateway.beginRun(grant('production'))
  expect(useEditorStore.getState().canvasMode).toBe('run')
  useEditorStore.getState().setCanvasMode('edit')
  await waitFor(() => expect(useEditorStore.getState().errorMessage).toContain('只读预览'))
  expect(useEditorStore.getState().canvasMode).toBe('run')
  await expect(useEditorStore.getState().saveCourseDocument()).rejects.toThrow('任务结算后')
  expect(session.read().revision).toBe(before.revision)
  await gateway.stop('production')
  expect(useEditorStore.getState().canvasMode).toBe('edit')
  useEditorStore.setState({ canvasMode: 'run' })
  await gateway.beginRun(grant('failed'))
  await gateway.stop('failed')
  expect(useEditorStore.getState().canvasMode).toBe('run')
})

it('notifies the actual projection after a published start fails, while retaining another live generation owner', async () => {
  const { host, gateway, session, grant } = await fixture(), events: boolean[] = []
  const unsubscribe = session.subscribe(event => { if (event.type === 'state') events.push(event.head.humanEditingBlocked === true) })
  cleanups.push(unsubscribe)
  const install = session.setHumanEditingGuard.bind(session)
  const failAfterPublish = () => vi.spyOn(session, 'setHumanEditingGuard').mockImplementationOnce(guard => {
    install(guard); throw new Error('fixture: published setup failed')
  })
  failAfterPublish()
  await expect(gateway.beginRun(grant('failed'))).rejects.toThrow('published setup failed')
  expect(events).toContain(true); expect(events.at(-1)).toBe(false)
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(false)
  await gateway.beginRun(grant('production'))
  failAfterPublish()
  await expect(gateway.beginRun({ ...grant('failed'), documents: [{ documentId: session.documentId, writable: [] }] }))
    .rejects.toThrow('published setup failed')
  expect(events.at(-1)).toBe(true)
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(true)
  await gateway.stop('production')
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(false)
})
