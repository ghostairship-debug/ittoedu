import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { ProgramFilesDialog, ProgramDraftSaveContext, type ProgramDraftSave } from '../../src/renderer/documents/ProgramFilesDialog'
import type { ComponentAuthorField } from '../../src/shared/contracts/component-platform/runtime'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

const entry = '地图/路线.html', html = '<h1>春天</h1>\r\n<p>花谷</p>\n<!--尾-->\r', css = 'h1 {\r\n  color: red;\r\n}'
function setup(source = html, field?: ComponentAuthorField) {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
  const project = createBlankCourseProjectV10()
  const files = [{ path: 'style.css', assetId: 'css' }, { path: entry, assetId: 'html' },
    { path: '插图/地图.png', assetId: 'png' }, { path: 'vote.js', assetId: 'js' }]
  project.instances.web = { id: 'web', definitionId: 'web', data: { html: '工程中的编译稿' },
    authoring: { programOriginal: { entry, version: 'original', files } } }
  const encode = (text: string) => new TextEncoder().encode(text)
  const assets = { css: encode(css), html: encode('\uFEFF' + source), png: Uint8Array.of(0, 255), js: encode('let n = 3') }
  const target = { project, resources: { assets, components: {} }, documentId: 'doc', epoch: 'epoch',
    editingProject: project, surfaceId: project.rootIds[0], activeStateId: null, instanceIds: ['web'], instanceId: 'web' }
  const apply = vi.fn<Parameters<typeof ProgramFilesDialog>[0]['apply']>(async () => {}), close = vi.fn()
  const save = { current: null as ProgramDraftSave | null }
  const { unmount } = render(<ProgramDraftSaveContext.Provider value={draft => { save.current = draft }}>
    <ProgramFilesDialog target={target} instanceId="web" field={field} apply={apply} close={close} />
  </ProgramDraftSaveContext.Provider>)
  return { apply, close, save, unmount }
}
const button = (name: string) => screen.getByRole('button', { name })
const editor = () => EditorView.findFromDOM(screen.getByRole('textbox', { name: '纯文本编辑' }))!
function replace(view: EditorView, from: string, insert: string) {
  const anchor = view.state.doc.toString().indexOf(from)
  act(() => view.dispatch({ selection: { anchor, head: anchor + from.length } }))
  act(() => view.dispatch(view.state.replaceSelection(insert)))
}

it('opens at the bound element, offers script mentions separately and leaves the draft caret alone', () => {
  const element = '<button class="next" onclick="advance()">\r\n  下一步\r\n</button>'
  const script = '// 下一步加一'
  const source = ['<button>下一步</button>', element, '<script>', script, 'function advance() { n++ }', '</script>'].join('\r\n')
  const { save } = setup(source, { kind: 'text', initialValue: '下一步', bindingStatus: 'bound',
    binding: { kind: 'dom', baseline: '\n  下一步\n', path: [
      { tag: 'body', index: 1 }, { tag: 'button', index: 1, attributes: { class: 'next' } },
    ] } })
  const page = editor()
  const selected = () => page.state.sliceDoc(page.state.selection.main.from, page.state.selection.main.to)
  expect(selected()).toBe(element.replaceAll('\r\n', '\n'))
  const clues = screen.getByRole('combobox', { name: '画布选区相关线索' })
  expect(clues).toHaveTextContent('脚本线索 · 第 6 行')
  fireEvent.change(clues, { target: { value: '0' } })
  expect(selected()).toBe(script)
  expect(save.current).toBeNull()
  fireEvent.click(button('画布选区 · 第 2 行'))
  expect(selected()).toContain('onclick="advance()"')
  replace(page, 'n++', 'n += 3')
  expect(clues).not.toBeInTheDocument()
  const caret = page.state.selection.main.head
  fireEvent.click(button('style.css'))
  fireEvent.click(button(entry))
  expect(editor().state.selection.main.head).toBe(caret)
  expect(editor().state.doc.toString()).toContain('n += 3')
})

it('holds each file selection and undo independently, then applies only changed raw text and retains failed drafts', async () => {
  const { apply, close } = setup()
  expect(button(entry)).toHaveAttribute('aria-pressed', 'true')
  expect(button('应用到工程')).toBeDisabled()
  const page = editor()
  replace(page, '花谷', '湖畔')
  const caret = page.state.selection.main.head
  fireEvent.click(button('style.css'))
  const style = editor()
  expect(button('撤销')).toBeDisabled()
  replace(style, 'red', 'green')
  fireEvent.click(button('撤销'))
  expect(style.state.sliceDoc(style.state.selection.main.from, style.state.selection.main.to)).toBe('red')
  fireEvent.click(button('重做'))
  expect(style.state.doc.toString()).toContain('green')
  fireEvent.click(button('插图/地图.png'))
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.getByText(/无法按 UTF-8 文本编辑/)).toBeInTheDocument()
  fireEvent.click(button(entry))
  expect(editor()).toBe(page)
  expect(page.state.selection.main.head).toBe(caret)
  expect(page.state.doc.toString()).toContain('湖畔')
  apply.mockRejectedValueOnce(new Error('样式文件缺少结束括号'))
  fireEvent.click(button('应用到工程'))
  expect(await screen.findByRole('alert')).toHaveTextContent('样式文件缺少结束括号')
  expect(close).not.toHaveBeenCalled()
  expect(apply).toHaveBeenCalledWith({ [entry]: html.replace('花谷', '湖畔'), 'style.css': css.replace('red', 'green') }, {}, undefined)
  fireEvent.click(button('style.css'))
  expect(editor()).toBe(style)
  expect(style.state.doc.toString()).toContain('green')
  fireEvent.keyDown(style.contentDOM, { key: 'z', ctrlKey: true })
  fireEvent.click(button('应用到工程'))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(apply).toHaveBeenLastCalledWith({ [entry]: html.replace('花谷', '湖畔') }, {}, undefined)
})

it('never commits unchanged, composing or cancelled input', async () => {
  const { apply, close } = setup()
  const page = editor()
  replace(page, '春天', '初夏')
  fireEvent.click(button('撤销'))
  expect(button('应用到工程')).toBeDisabled()
  fireEvent.click(button('重做'))
  fireEvent.compositionStart(page.contentDOM)
  fireEvent.click(button('应用到工程'))
  expect(screen.getByRole('alert')).toHaveTextContent('输入法')
  await act(async () => { fireEvent.compositionEnd(page.contentDOM) })
  fireEvent.click(button('取消'))
  expect(close).toHaveBeenCalledOnce()
  expect(apply).not.toHaveBeenCalled()
})

it('prepares only the active modal for an explicit save and keeps failed or composing drafts', async () => {
  const { apply, close, save, unmount } = setup()
  expect(save.current).toBeNull()
  expect(apply).not.toHaveBeenCalled()
  replace(editor(), '花谷', '南山')
  expect(save.current).toMatchObject({ documentId: 'doc', epoch: 'epoch' })
  fireEvent.click(button('vote.js'))
  const script = editor()
  replace(script, '3', '5')
  fireEvent.click(button('关闭网页源码'))
  expect(screen.getByRole('alert')).toHaveTextContent('放弃')
  expect(close).not.toHaveBeenCalled()
  fireEvent.compositionStart(script.contentDOM)
  await act(async () => { expect(await save.current!.prepare()).toBe(false) })
  expect(apply).not.toHaveBeenCalled()
  await act(async () => { fireEvent.compositionEnd(script.contentDOM) })
  apply.mockRejectedValueOnce(new Error('网页构建失败'))
  await act(async () => { expect(await save.current!.prepare()).toBe(false) })
  expect(screen.getByRole('alert')).toHaveTextContent('网页构建失败')
  expect(close).not.toHaveBeenCalled()
  await act(async () => {
    const first = save.current!.prepare()
    expect(await save.current!.prepare()).toBe(false)
    expect(await first).toBe(true)
  })
  expect(apply).toHaveBeenCalledTimes(2)
  expect(apply).toHaveBeenLastCalledWith({ [entry]: html.replace('花谷', '南山'), 'vote.js': 'let n = 5' }, {}, undefined)
  expect(close).toHaveBeenCalledOnce()
  unmount()
  expect(save.current).toBeNull()
})
