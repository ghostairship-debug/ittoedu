import { useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CourseEditorFrame } from '../../src/renderer/documents/CourseEditorChromeContext'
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

it('projects live generation into the real Bridge and Chrome, preserves the mounted editor and leaves only the preview interactive', async () => {
  const { host, gateway, session, grant } = await fixture()
  await host.editTitle('已有人类修改')
  const before = session.read()
  function View() {
    const view = useSyncExternalStore(host.bridge.subscribe, host.bridge.read)
    const [preview, setPreview] = useState(false)
    return <CourseEditorFrame lightTools={<button>编辑工具</button>} readOnly={view.snapshot?.humanEditingBlocked}
      onPreview={() => setPreview(true)}>
      <input aria-label="保留中的输入" defaultValue="未提交文字" />
      {preview && createPortal(<section role="dialog"><button onClick={() => setPreview(false)}>关闭当前预览</button></section>, document.body)}
    </CourseEditorFrame>
  }
  render(<View />)
  const input = screen.getByLabelText('保留中的输入')
  fireEvent.change(input, { target: { value: '仍需保留的原稿' } })
  await act(async () => { await gateway.beginRun(grant('production')) })
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(true)
  expect(session.read().revision).toBe(before.revision)
  expect(input.closest('[inert]')).not.toBeNull()
  expect(input.closest('.course-editor-frame')).toHaveClass('course-editor-frame--generating')
  expect(screen.getByRole('button', { name: '预览当前进度' }).closest('[inert]')).toBeNull()
  await expect(host.editTitle('禁止提交')).rejects.toThrow('AI 正在生成')
  await expect(host.bridge.undo()).rejects.toThrow('AI 正在生成')
  expect(session.read().revision).toBe(before.revision)
  fireEvent.click(screen.getByRole('button', { name: '预览当前进度' }))
  expect(input.closest('[inert]')).not.toBeNull()
  expect(screen.getByRole('dialog').closest('[inert]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '关闭当前预览' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => { await gateway.stop('production') })
  expect(host.bridge.read().snapshot?.humanEditingBlocked).toBe(false)
  expect(input.closest('[inert]')).toBeNull()
  expect(screen.getByLabelText('保留中的输入')).toBe(input)
  expect(input).toHaveValue('仍需保留的原稿')
  await act(async () => { await host.editTitle('恢复编辑') })
  expect(session.read()).toMatchObject({ revision: before.revision + 1, model: { project: { title: '恢复编辑' } } })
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
