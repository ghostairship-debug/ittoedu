import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentToolGateway } from '../../src/core/tools/DocumentToolGateway'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ScenePanel } from '../../src/renderer/ui/ScenePanel'
import { BottomSceneNavigator } from '../../src/renderer/ui/BottomSceneNavigator'
import { createCourseDocumentHost } from '../helpers/courseDocumentHost'

vi.mock('../../src/renderer/ui/SceneThumbnail', () => ({ SceneThumbnail: () => <span /> }))
const disposals: Array<() => void | Promise<void>> = []
afterEach(async () => {
  cleanup()
  for (const dispose of disposals.splice(0).reverse()) await dispose()
  useEditorStore.getState().courseBridge.dispose()
})

it.each(['tree', 'cards'] as const)('retains the pending %s name when generation starts in the same batch as blur', async surface => {
  const host = await createCourseDocumentHost()
  disposals.push(() => host.dispose())
  await useEditorStore.getState().connectCourseDocuments(host.api)
  useEditorStore.setState({ canvasMode: 'edit' })
  useEditorStore.getState().setEditingScope('scene')
  const documentId = useEditorStore.getState().courseView.activeDocumentId!
  const session = host.registry.get(documentId)
  const gateway = new DocumentToolGateway(host.registry, [host.driver], () => crypto.randomUUID())
  disposals.push(() => gateway.stop('rename-race'))
  const rendered = render(surface === 'tree' ? <ScenePanel /> : <BottomSceneNavigator documentId={documentId} />)
  let input: HTMLInputElement
  if (surface === 'tree') {
    const row = rendered.container.querySelector<HTMLButtonElement>('.course-page-tree__label')!
    fireEvent.doubleClick(row)
    input = rendered.container.querySelector<HTMLInputElement>('.scene-name-input')!
  } else {
    const card = rendered.container.querySelector<HTMLElement>('.bottom-scene-card')!
    fireEvent.contextMenu(card)
    fireEvent.click(within(screen.getByRole('menu', { name: '页面操作' })).getByRole('menuitem', { name: '重命名' }))
    input = screen.getByRole('textbox', { name: '页面名称' })
  }
  expect(input).toBeTruthy()
  fireEvent.change(input, { target: { value: '保留这段尚未提交的名称' } })
  const before = session.read()
  await act(async () => {
    await gateway.beginRun({ runId: 'rename-race', actor: 'agent', holdHumanEditing: true,
      documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    expect(useEditorStore.getState().courseView.snapshot?.humanEditingBlocked).toBe(true)
    fireEvent.blur(input)
  })
  expect(session.read().revision).toBe(before.revision)
  expect(input).toBeInTheDocument()
  expect(input).toHaveValue('保留这段尚未提交的名称')
  await act(async () => { await gateway.stop('rename-race') })
  expect(input).toBeInTheDocument()
  expect(input).toBeEnabled()
  expect(input).toHaveValue('保留这段尚未提交的名称')
})

it('restores the generation document original mode after visiting another document with a different mode', async () => {
  const host = await createCourseDocumentHost()
  disposals.push(() => host.dispose())
  await useEditorStore.getState().connectCourseDocuments(host.api)
  const originalDocumentId = useEditorStore.getState().courseView.activeDocumentId!
  await useEditorStore.getState().createCourseDocument('slide')
  const otherDocumentId = useEditorStore.getState().courseView.activeDocumentId!
  await useEditorStore.getState().activateCourseDocument(originalDocumentId)
  useEditorStore.setState({ canvasMode: 'edit' })
  const gateway = new DocumentToolGateway(host.registry, [host.driver], () => crypto.randomUUID())
  disposals.push(() => gateway.stop('mode-restore'))
  await gateway.beginRun({ runId: 'mode-restore', actor: 'agent', holdHumanEditing: true,
    documents: [{ documentId: originalDocumentId, writable: [{ kind: 'document' }] }] })
  expect(useEditorStore.getState().canvasMode).toBe('run')
  await useEditorStore.getState().activateCourseDocument(otherDocumentId)
  expect(useEditorStore.getState().courseView.snapshot?.humanEditingBlocked).not.toBe(true)
  useEditorStore.getState().setCanvasMode('run')
  await waitFor(() => expect(useEditorStore.getState().canvasMode).toBe('run'))
  await useEditorStore.getState().activateCourseDocument(originalDocumentId)
  expect(useEditorStore.getState().courseView.snapshot?.humanEditingBlocked).toBe(true)
  expect(useEditorStore.getState().canvasMode).toBe('run')
  await gateway.stop('mode-restore')
  expect(useEditorStore.getState().courseView.snapshot?.humanEditingBlocked).not.toBe(true)
  expect(useEditorStore.getState().canvasMode).toBe('edit')
  disposals.push(() => gateway.stop('mode-restore-background'))
  await gateway.beginRun({ runId: 'mode-restore-background', actor: 'agent', holdHumanEditing: true,
    documents: [{ documentId: originalDocumentId, writable: [{ kind: 'document' }] }] })
  await useEditorStore.getState().activateCourseDocument(otherDocumentId)
  useEditorStore.getState().setCanvasMode('run')
  await waitFor(() => expect(useEditorStore.getState().canvasMode).toBe('run'))
  await gateway.stop('mode-restore-background')
  expect(useEditorStore.getState().courseView.activeDocumentId).toBe(otherDocumentId)
  expect(useEditorStore.getState().canvasMode).toBe('run')
})
