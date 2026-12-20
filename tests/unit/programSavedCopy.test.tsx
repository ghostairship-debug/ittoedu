import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { useEditorStore } from '../../src/renderer/store/editorStore'
import { ProgramDirectory } from '../../src/renderer/ui/ProgramDirectory'
import { createV10StoreHost } from '../helpers/courseV10StoreHost'

const store = useEditorStore.getState
beforeAll(async () => { await loadBuiltinComponentSource('guoling.html-program') })
afterEach(() => { cleanup(); store().courseBridge.dispose() })

async function openDirectory() {
  const project = createBlankProgramProject('检票')
  const id = project.rootIds[0]
  const item = project.instances[id]
  item.data = { html: '<dialog><p></p><form></form></dialog>' }
  const copy = (baseline: string) => ({
    kind: 'text' as const,
    binding: { kind: 'dom' as const, path: [{ tag: 'body', index: 1 }, { tag: 'dialog', index: 0 }, { tag: 'p', index: 0 }], textIndex: 0, baseline },
    overrides: { text: '请到服务处', geometry: { translateX: 11 } }
  })
  item.authoring = { records: { left: copy('请到北楼'), right: copy('请到南楼') } }
  const host = await createV10StoreHost(project, undefined, false)
  await store().connectCourseDocuments(host.api)
  render(<ProgramDirectory documentId={host.first.documentId} rootInstanceId={id} />)
  const search = await screen.findByLabelText('搜索程序内容')
  fireEvent.change(search, { target: { value: '服务处' } })
  return { host, id, search, read: () => host.model().project.instances[id] }
}

it('finds an existing local edit with no visible scene, without entering a form or addressing its shared paragraph', async () => {
  const { host, read, search } = await openDirectory()
  const before = structuredClone(read())
  expect(screen.getAllByRole('button', { name: '修改这条文字' })).toHaveLength(2)
  fireEvent.change(search, { target: { value: '南楼' } })
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(host.first.read().undoDepth).toBe(0)
  fireEvent.click(screen.getByRole('button', { name: '修改这条文字' }))
  fireEvent.change(screen.getByLabelText('局部显示文字'), { target: { value: '请到南楼二层' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '完成编辑' })) })
  const expected = structuredClone(before)
  expected.authoring!.records!.right.overrides.text = '请到南楼二层'
  expect(read()).toEqual(expected)
  expect(host.first.read().undoDepth).toBe(1)
  await act(async () => { await store().courseBridge.undo(host.first.documentId) })
  expect(read()).toEqual(before)
})

it('keeps a newer edit to the same record and the unfinished draft when saving from an old search result', async () => {
  const { host, id, read } = await openDirectory()
  fireEvent.click(screen.getAllByRole('button', { name: '修改这条文字' })[0])
  fireEvent.change(screen.getByLabelText('局部显示文字'), { target: { value: '未交改文' } })
  const bridge = store().courseBridge
  await act(async () => {
    const target = bridge.captureOwnedTarget(host.first.documentId)
    await bridge.editCaptured(bridge.capture([{ type: 'authoring.set', instanceId: id,
      path: ['records', 'left', 'overrides', 'text'], value: '已接回的改文' }], target))
  })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '完成编辑' })) })
  expect(read().authoring?.records?.left.overrides.text).toBe('已接回的改文')
  expect((screen.getByLabelText('局部显示文字') as HTMLTextAreaElement).value).toBe('未交改文')
  expect(host.first.read().undoDepth).toBe(1)
})

it('isolates one dialog draft from the program, treating pasted markup as text', async () => {
  const { host, read, search } = await openDirectory()
  const before = structuredClone(read())
  fireEvent.change(search, { target: { value: '北楼' } })
  fireEvent.click(screen.getByRole('button', { name: '修改这条文字' }))
  const text = '北楼 <button>确认</button>'
  fireEvent.change(screen.getByLabelText('局部显示文字'), { target: { value: text } })
  const show = HTMLDialogElement.prototype.showModal
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  try {
    fireEvent.click(screen.getByRole('button', { name: '查看弹窗文字' }))
    const frame = screen.getByTitle('弹窗文字排版')
    expect(frame).toHaveAttribute('sandbox', '')
    const doc = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html')
    expect(doc.querySelector('dialog p')?.textContent).toBe(text)
    expect(doc.querySelector('button,form,script')).toBeNull()
    expect(read()).toEqual(before)
    expect(host.first.read().undoDepth).toBe(0)
  } finally { HTMLDialogElement.prototype.showModal = show }
})
