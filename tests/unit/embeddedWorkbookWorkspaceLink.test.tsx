import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { editEmbeddedWorkbook, insertEmbeddedWorkbook } from '../../src/renderer/composition/embeddedWorkbook'
import { usePropertiesAuthoringBinding } from '../../src/renderer/composition/properties/usePropertiesAuthoringBinding'
import { XlsxCourseTables } from '../../src/renderer/composition/XlsxCourseTables'
import { WorkspaceMediaSourceProvider } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import { PropertiesPanelRouter } from '../../src/renderer/ui/properties/PropertiesPanelRouter'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { EmbeddedWorkbookRequest, EmbeddedWorkbookResult } from '../../src/shared/workbench/embeddedWorkbook'
import type { WorkspaceFilesAPI, WorkspaceFilesChange, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import { createV10StoreHost, deferred } from '../helpers/courseV10StoreHost'

const state = () => useEditorStore.getState()
afterEach(() => { cleanup(); state().courseBridge.dispose(); vi.unstubAllGlobals() })

function Inspector() {
  return <PropertiesPanelRouter context={usePropertiesAuthoringBinding({ onReplaceImage() {} })} />
}

it('follows a workspace source without a selection, preserves undo and local edits, pins a Git version and detaches', async () => {
  const host = await createV10StoreHost(createBlankCourseProjectV10(), undefined, false)
  await state().connectCourseDocuments(host.api)
  const kernel = state().courseKernel
  const path = '原表/报名.xlsx', workspaceId = 'spring', commit = 'd'.repeat(40)
  let value = 12, reads = 0
  const slowRead = deferred(), scopeCheck = deferred()
  const subscribers = new Set<(e: WorkspaceFilesChange) => void>()
  const files = (async (req: WorkspaceFilesRequest) => {
    if (req.type === 'root') return { workspaceId, resolvedPath: req.directory, rootEntryId: 'root' }
    if (req.type === 'watch' || req.type === 'unwatch') return { workspaceId, watching: req.type === 'watch' }
    if (req.type === 'workspace-links' && req.request.action === 'scope') {
      if (req.request.path !== '历史副本/带走.glx') return null
      await scopeCheck.promise
      return 'D:/春游/历史副本'
    }
    if (req.type === 'workspace-links' && req.request.action === 'sources' && req.request.format === 'xlsx') return [path]
    if (req.type === 'workspace-links' && req.request.action === 'read') {
      ++reads
      const bytes = new Uint8Array([value])
      if (value === 15) await slowRead.promise
      return { bytes, name: '报名.xlsx', path, version: resourceContentSha256(bytes) }
    }
    if (req.type === 'workspace-versions' && req.request.action === 'list')
      return { versions: [{ name: '初稿', commit, files: [{ path }] }] }
    if (req.type === 'workspace-versions' && req.request.action === 'read' && req.request.commit === commit)
      return { path, bytes: new Uint8Array([9]) }
    throw new Error('Unexpected request: ' + JSON.stringify(req))
  }) as WorkspaceFilesAPI
  files.subscribe = listener => { subscribers.add(listener); return () => subscribers.delete(listener) }
  const embeddedWorkbook = async (input: EmbeddedWorkbookRequest): Promise<EmbeddedWorkbookResult> => {
    const bytes = input.content ? new Uint8Array([32]) : input.bytes!
    return { snapshot: { bytes, binding: { path, fileVersion: resourceContentSha256(bytes), bindingVersion: 1 },
      history: { undoDepth: 0, redoDepth: 0, entries: [] },
      inspection: { format: 'xlsx', sheets: [{ name: '数据', part: 'xl/worksheets/sheet1.xml', cells: [{ cell: 'A1', value: bytes[0] }] }] } } }
  }
  vi.stubGlobal('desktopAPI', { workspaceFiles: files, embeddedWorkbook })
  const id = await insertEmbeddedWorkbook(kernel, kernel.captureTarget(), { bytes: new Uint8Array([11]) })
  const assetId = host.model().project.instances[id].authoring!.workbook!.assetId
  const asset = () => host.model().project.assets[assetId]
  const saved = () => host.model().resources.assets[assetId][0]
  render(<WorkspaceMediaSourceProvider directory="D:/春游" files={files}>
    <XlsxCourseTables><Inspector /></XlsxCourseTables>
  </WorkspaceMediaSourceProvider>)
  const change = (n: number) => act(async () => {
    value = n
    for (const emit of subscribers) emit({ workspaceId, changedPaths: [path] })
    await Promise.resolve()
  })
  const click = async (name: string) => {
    const button = await screen.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    await act(async () => { fireEvent.click(button) })
  }
  fireEvent.click(await screen.findByText('工作空间关联'))
  await click('采用并关联')
  await waitFor(() => expect(reads).toBeGreaterThan(1))
  expect(saved()).toBe(12)
  expect(asset().workspaceLink?.mode).toBe('live')
  act(() => kernel.selectInstances([]))
  await act(async () => {
    const { project, resources } = host.model()
    await state().createCourseDocumentFrom(project, resources)
  })
  const second = kernel.readView().activeDocumentId!
  const secondValue = () => host.registry.get(second).read().model.resources.assets[assetId][0]
  expect(second).not.toBe(host.first.documentId)
  await change(15)
  await change(19)
  await waitFor(() => expect(saved()).toBe(19))
  await act(async () => { slowRead.resolve() })
  expect(secondValue()).toBe(19)
  expect(saved()).toBe(19)
  await act(async () => { await state().activateCourseDocument(host.first.documentId) })
  await act(async () => { await kernel.navigateHistory('undo') })
  expect(saved()).toBe(12)
  act(() => kernel.selectInstances([id]))
  expect(await screen.findByText(/来源与工程中采用的版本不同/)).toBeTruthy()
  await change(19)
  expect(saved()).toBe(12)
  await change(20)
  expect(saved()).toBe(20)
  fireEvent.click(screen.getByText(/工作空间关联/))
  fireEvent.change(screen.getByLabelText('关联方式'), { target: { value: 'manual' } })
  await click('暂停实时跟随')
  await change(21)
  expect(saved()).toBe(20)
  await click('刷新工作簿')
  expect(saved()).toBe(21)
  fireEvent.change(screen.getByLabelText('关联方式'), { target: { value: 'live' } })
  await click('更换关联')
  expect(asset().workspaceLink?.mode).toBe('live')
  await act(async () => { await editEmbeddedWorkbook(kernel, id, { path, fileVersion: asset().workbookVersion!, bindingVersion: 1 },
    { format: 'xlsx', edits: [{ sheet: '数据', cell: 'A1', value: 32 }] }) })
  await change(22)
  expect(saved()).toBe(32)
  expect(await screen.findByText(/工程内的工作簿已单独修改/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('关联方式'), { target: { value: 'pinned' } })
  await screen.findByLabelText('历史版本')
  fireEvent.click(screen.getByLabelText('用来源替换工程内的工作簿修改'))
  await click('更换关联')
  expect(asset().workspaceLink).toMatchObject({ mode: 'pinned', commit })
  await change(27)
  expect(saved()).toBe(9)
  expect(secondValue()).toBe(27)
  await click('解除关联')
  expect(asset().workspaceLink).toBeUndefined()
  expect(saved()).toBe(9)
  await click('采用并关联')
  expect(asset().workspaceLink?.mode).toBe('live')
  await act(async () => { await host.api.save(host.first.documentId, 'D:/春游备份/带走.glx') })
  expect(await screen.findByText(/工程位于当前工作空间外/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '刷新工作簿' })).toBeNull()
  await change(29)
  expect(saved()).toBe(27)
  expect(secondValue()).toBe(29)
  await click('解除关联')
  expect(asset().workspaceLink).toBeUndefined()
  expect(screen.queryByRole('button', { name: '采用并关联' })).toBeNull()
  expect(saved()).toBe(27)

  await act(async () => {
    await state().activateCourseDocument(second)
    kernel.selectInstances([id])
    await host.api.save(second, 'D:/春游/讲义/普通稿.glx')
  })
  await change(30)
  expect(secondValue()).toBe(30)
  const beforeCopy = reads
  await act(async () => { await host.api.save(second, 'D:/春游/历史副本/带走.glx') })
  expect(await screen.findByText(/正在确认工程所在的工作空间/)).toBeTruthy()
  await change(31)
  await act(async () => { scopeCheck.resolve() })
  expect(await screen.findByText(/请将“D:\/春游\/历史副本”作为工作空间打开/)).toBeTruthy()
  fireEvent.click(screen.getByText(/工作空间关联/))
  expect(screen.queryByLabelText('关联方式')).toBeNull()
  await change(33)
  expect(reads).toBe(beforeCopy)
  expect(secondValue()).toBe(30)
  await click('解除关联')
  expect(screen.queryByRole('button', { name: '解除关联' })).toBeNull()
  expect(secondValue()).toBe(30)
})
