// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../src/renderer/glx/GlxSourceEditor'
import { CanvasPlainTextEditor } from '../../src/renderer/ui/CanvasPlainTextEditor'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('opens a collapsed caret and commits ordinary Escape in the canvas editor', async () => {
  const values: string[] = [], bounds = { x: 0, y: 0, width: 200, height: 40 }
  const ui = render(<CanvasPlainTextEditor bounds={bounds} label="正文" value="old" initialCaret={1} onCommit={value => values.push(value)} onCancel={() => values.push('cancel')} />)
  const input = ui.getByLabelText('正文') as HTMLInputElement
  await waitFor(() => expect(input.selectionStart).toBe(1))
  expect(input.selectionEnd).toBe(1)
  fireEvent.change(input, { target: { value: 'kept' } })
  await act(async () => fireEvent.keyDown(input, { key: 'Escape' }))
  expect(values).toEqual(['kept'])
})

const path = 'index.html'
const code = () => screen.getByLabelText<HTMLTextAreaElement>('原件源码')
const pick = [
  { name: 'html', index: 0, id: '', className: '' }, { name: 'body', index: 1, id: '', className: '' },
  { name: 'main', index: 0, id: '', className: '' }, { name: 'h2', index: 1, id: 'name', className: '' },
]

it.each(['HTML', 'script'])('applies only the picked %s field after IME, advances its revision after a delayed ACK and keeps the other original intact', async kind => {
  const html = '<main><h2>old</h2><h2 id="name" style="color:red">' + (kind === 'HTML' ? 'old' : '') + '</h2></main>'
  const script = '<script>const actual={title:"old"};document.getElementById("name").textContent=actual.title</script>'
  const original = kind === 'HTML' ? html : html + script
  const model = createGlxModel({ title: '标题', files: { [path]: Buffer.from(original), 'copy.html': Buffer.from(original) } })
  const session = new ProjectEditSession(modelToProjectData(model))
  const read = () => session.snapshot().files[path] as string
  const firstRevision = session.revision
  let accept!: () => void
  const gate = new Promise<void>(resolve => { accept = resolve })
  const commit = vi.fn(async (next: string, expected: number) => {
    await gate
    const project = session.snapshot()
    project.files[path] = next
    session.commit(project, expected)
  })
  const ref = createRef<GlxSourceEditorHandle>()
  const editor = () => <GlxSourceEditor ref={ref} path={path} source={read()} revision={session.revision}
    previewUrl="about:blank" point={{ x: .5, y: .5 }} onDirtyChange={() => {}} onClose={() => {}} onCommit={commit} />
  const view = render(editor())
  const frame = screen.getByTitle<HTMLIFrameElement>('原件画面')
  const post = vi.spyOn(frame.contentWindow!, 'postMessage')
  fireEvent.load(frame)
  const { request } = post.mock.calls[0][0]
  const data = { type: 'glx.edit.hit', request, path: pick, box: pick, text: 'old', display: 'block', translate: 'none',
    inverse: [1, 0, 0, 1], rect: { x: 0, y: 32, width: 144, height: 32 } }
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })) })
  const field = screen.getByRole('textbox', { name: '选中文字' })
  expect(field).toHaveValue('old')
  const literal = kind === 'HTML' ? 'old' : '"old"'
  expect(code().selectionStart).toBe(original.lastIndexOf(literal))
  expect(code().value.slice(code().selectionStart, code().selectionEnd)).toBe(literal)
  fireEvent.compositionStart(field)
  fireEvent.change(field, { target: { value: 'nan' } })
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
  expect(read()).toBe(original)
  expect(commit).not.toHaveBeenCalled()
  fireEvent.compositionEnd(field)
  fireEvent.change(field, { target: { value: '南 & 北' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  const first = kind === 'HTML' ? original.replace('red">old', 'red">南 &amp; 北') : original.replace('"old"', '"南 & 北"')
  await waitFor(() => expect(commit).toHaveBeenCalledWith(first, firstRevision))
  expect(field).toBeDisabled()
  expect(code()).toHaveValue(first)
  expect(read()).toBe(original)
  await act(async () => {
    const pending = ref.current!.flush()
    accept()
    expect(await pending).toBe(true)
  })
  view.rerender(editor())
  expect(commit).toHaveBeenCalledTimes(1)
  expect(session.undoDepth).toBe(1)
  expect(read()).toBe(first)
  const nextRevision = session.revision
  const second = first.replace('南', '东')
  fireEvent.change(code(), { target: { value: second } })
  await act(async () => { expect(await ref.current!.flush()).toBe(true) })
  expect(commit).toHaveBeenLastCalledWith(second, nextRevision)
  const reopened = modelToProjectData(projectDataToGlxModel(session.snapshot(), model))
  expect(reopened.files).toMatchObject({ [path]: second, 'copy.html': original })
  expect(session.undo()).toBe(true)
  expect(read()).toBe(first)
  expect(session.undo()).toBe(true)
  expect(read()).toBe(original)
})
