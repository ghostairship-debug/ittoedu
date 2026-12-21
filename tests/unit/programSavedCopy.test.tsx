// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxSourceEditor } from '../../src/renderer/glx/GlxSourceEditor'

afterEach(cleanup)

const path = '楼层.html'
const initial = '<main><p id="left">请到北楼</p><p id="right">请到南楼</p><aside hidden>请到南楼</aside></main>'
const button = (name: string) => screen.getByRole('button', { name })
const text = () => screen.getByRole('textbox', { name: '选中文字' })
const raw = () => screen.getByLabelText<HTMLTextAreaElement>('原件源码')

function selectSouth() {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({
    title: '楼层', files: { [path]: Buffer.from(initial) },
  })))
  const read = () => session.snapshot().files[path] as string
  const commit = vi.fn(async (next: string, revision: number) => {
    const project = session.snapshot()
    project.files[path] = next
    session.commit(project, revision)
  })
  const editor = () => <GlxSourceEditor path={path} source={read()} revision={session.revision}
    previewUrl="about:blank" point={{ x: .5, y: .5 }} onDirtyChange={() => {}} onClose={() => {}} onCommit={commit} />
  const view = render(editor())
  const frame = screen.getByTitle<HTMLIFrameElement>('原件画面')
  const post = vi.spyOn(frame.contentWindow!, 'postMessage')
  fireEvent.load(frame)
  const { request } = post.mock.calls[0][0]
  const route = [
    { name: 'html', index: 0, id: '', className: '' }, { name: 'body', index: 1, id: '', className: '' },
    { name: 'main', index: 0, id: '', className: '' }, { name: 'p', index: 1, id: 'right', className: '' },
  ]
  const data = {
    type: 'glx.edit.hit', request, path: route, box: route, text: '请到南楼', display: 'block', translate: 'none',
    inverse: [1, 0, 0, 1], rect: { x: 0, y: 32, width: 144, height: 32 },
  }
  act(() => { window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data })) })
  const change = (value: string) => fireEvent.change(text(), { target: { value } })
  return { session, read, commit, change, refresh: () => view.rerender(editor()) }
}

it('writes only the selected occurrence into the original and can undo it without touching its hidden peer', async () => {
  const { session, read, change } = selectSouth()
  expect(text()).toHaveValue('请到南楼')
  const area = raw()
  expect(area.selectionStart).toBe(initial.indexOf('请到南楼'))
  expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('请到南楼')
  change('请到南楼二层')
  expect(read()).toBe(initial)
  fireEvent.click(button('应用修改'))
  await waitFor(() => expect(read()).toBe(initial.replace('请到南楼', '请到南楼二层')))
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(read()).toBe(initial)
})

it('retains a competing source change and an unfinished draft until the user explicitly restores the latest source', () => {
  const { session, read, change, commit, refresh } = selectSouth()
  change('未交改文')
  const project = session.snapshot()
  const incoming = initial.replace('请到南楼', '已接回的改文')
  project.files[path] = incoming
  session.commit(project, session.revision)
  refresh()
  expect(screen.getByRole('alert')).toHaveTextContent('源文件已在其他地方改变')
  expect(button('应用修改')).toBeDisabled()
  expect(text()).toHaveValue('未交改文')
  expect(read()).toBe(incoming)
  fireEvent.click(button('还原输入'))
  expect(raw()).toHaveValue(incoming)
  expect(commit).not.toHaveBeenCalled()
  expect(session.undoDepth).toBe(1)
})

it('keeps markup pasted into a text field as literal text in both the draft and saved source', async () => {
  const { read, change } = selectSouth()
  const pasted = '南楼 <button>确认 & 继续</button>'
  change(pasted)
  const doc = new DOMParser().parseFromString(raw().value, 'text/html')
  expect(doc.getElementById('right')?.textContent).toBe(pasted)
  expect(doc.querySelector('button')).toBeNull()
  expect(read()).toBe(initial)
  const draft = raw().value
  fireEvent.keyDown(text(), { key: 'Enter' })
  await waitFor(() => expect(read()).toBe(draft))
})
