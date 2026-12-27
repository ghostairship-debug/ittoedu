// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { GlxInspector } from '../../src/renderer/glx/GlxInspector'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import * as wordKernel from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContentOffThread as createOriginal } from '../../src/main/workbench/office/officeContentWorker'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { glxOfficeSession, openReadings } from '../helpers/glxOfficeSession'

afterEach(cleanup)
const sheet = '报名', book = '活动/报名.xlsx', word = '通知.docx', other = '旧稿/报名.xlsx'

async function originals() {
  // jsdom's ArrayBuffer realm differs from the real journal and structuredClone.
  const browserArray = globalThis.Uint8Array
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  onTestFinished(() => { globalThis.Uint8Array = browserArray })
  const excel = async (value: number) => (await createOriginal(undefined, { format: 'xlsx',
    operation: 'create', sheets: [{ name: sheet, rows: [['人数', value]] }] })).bytes
  const notice = await createOriginal(undefined, { format: 'docx', operation: 'create',
    blocks: [{ type: 'paragraph', text: '本期 18 人' }, { type: 'paragraph', text: '周五前确认' }] })
  const primary = await excel(18), previous = await excel(6)
  const scope = await glxOfficeSession({ [word]: notice.bytes, [book]: primary, [other]: previous },
    { links: [], publicCells: [{ path: book, sheet, cells: ['B1'] }] })
  await scope.bind(word, '18', { path: book, sheet, cell: 'B1', mode: 'live' })
  const read = (project = scope.snapshot()) =>
    inspectOfficeFields(project.files[word] as Uint8Array).paragraphs.map(p => p.text)
  function mount(writable: boolean) {
    const { session } = scope
    function Author() {
      const [path, setPath] = useState<string>()
      return <>
        <GlxInspector project={session.snapshot()} pageId="start" selected={[]} onOpen={setPath}
          onSelect={() => {}} onCamera={() => {}} onState={() => {}}
          onEdit={async () => { throw Error('无需将原件放到画布') }}
          onError={message => { throw Error(message) }} />
        {path && <GlxOfficeEditor path={path} revision={session.revision} bytes={scope.bytes(path)}
          onClose={() => setPath(undefined)}
          inspect={async input => (await executeGlxOffice(session, 'office.inspect', input, { writable })).data}
          edit={async (input, expectedRevision) =>
            (await executeGlxOffice(session, 'office.edit', input, { writable, expectedRevision })).data} />}
      </>
    }
    render(<Author />)
    return (path: string) => {
      fireEvent.change(screen.getByLabelText('工程原件'), { target: { value: path } })
      fireEvent.click(screen.getByRole('button', { name: '打开原件' }))
    }
  }
  return { scope, read, mount }
}

it('edits an unplaced workbook in the native grid, updates Word and the reader once, and preserves the other same-name original', async () => {
  const { scope, read, mount } = await originals()
  const before = scope.owner.read().undoDepth
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
  onTestFinished(() => { vi.restoreAllMocks() })
  if (!HTMLElement.prototype.scrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView') })
  }
  const open = mount(true)
  open(book)
  const field = await screen.findByLabelText('报名!B1', {}, { timeout: 5000 })
  expect(field).toHaveValue('18')
  fireEvent.doubleClick(field)
  field.focus()
  fireEvent.change(field, { target: { value: '27' } })
  // Keep the input focused until the editor's own flush.
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  await waitFor(() => expect(read()).toEqual(['本期 27 人', '周五前确认']), { timeout: 5000 })
  await waitFor(() => expect(screen.queryByLabelText('报名!B1')).toBeNull())
  expect(scope.owner.read().undoDepth).toBe(before + 1)
  expect(read(await scope.history('undo'))).toEqual(['本期 18 人', '周五前确认'])
  expect(read(await scope.history('redo'))).toEqual(['本期 27 人', '周五前确认'])
  const saved = await scope.save()
  expect(saved.canvas.blocks).toEqual([])
  expect(read(saved)).toEqual(['本期 27 人', '周五前确认'])
  expect((await openReadings(saved)).sheet(sheet).cell('B1')).toBe(27)
  open(other)
  expect(await screen.findByLabelText('报名!B1')).toHaveValue('6')
}, 20000)

it.each([false, true])('continues a Word replacement from its typing receipt, external revision: %s', async external => {
  const { scope, read } = await originals()
  const { session, owner } = scope, before = owner.read().undoDepth
  // jsdom has no caret geometry. Keep the native editor and project history.
  const create = wordKernel.createWordEditor
  let editor!: ReturnType<typeof create>
  const spy = vi.spyOn(wordKernel, 'createWordEditor').mockImplementation((...args) => {
    editor = create(...args)
    editor.view.setProps({ handleScrollToSelection: () => true })
    return editor
  })
  onTestFinished(() => { spy.mockRestore() })
  let writes = 0
  const edit = async (input: unknown, expectedRevision: number) => {
    writes++
    const { data } = await executeGlxOffice(session, 'office.edit', input, { expectedRevision, nativeEditor: true })
    if (external && writes === 1)
      await scope.edit(word, [{ type: 'paragraph', index: 1, text: '外部修订' }])
    mounted.rerender(panel())
    return data
  }
  const panel = () => <GlxOfficeEditor path={word} revision={session.revision} bytes={scope.bytes(word)}
    onClose={() => {}} inspect={async input => (await executeGlxOffice(session, 'office.inspect', input, { nativeEditor: true })).data}
    edit={edit} />
  const mounted = render(panel())
  await screen.findByRole('textbox', { name: '第 2 段' }, { timeout: 5000 })
  const { view } = editor
  act(() => { editor.focusParagraph(1, 5); view.dispatch(view.state.tr.insertText('，周五补录')) })
  fireEvent.keyDown(view.dom, { key: 'h', ctrlKey: true })
  fireEvent.change(screen.getByLabelText('查找文字'), { target: { value: '周五' } })
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '周六' } })
  fireEvent.click(screen.getByRole('button', { name: '全部替换' }))
  await waitFor(() => expect(owner.read().undoDepth).toBeGreaterThan(before), { timeout: 5000 })
  await waitFor(() => expect(screen.getByLabelText('通知.docx Word 编辑器')).toHaveAttribute('aria-busy', 'false'), { timeout: 5000 })
  if (external) {
    expect(writes).toBe(1)
    expect(read()[1]).toBe('外部修订')
    expect(view.state.doc.textContent).toContain('周六前确认，周六补录')
    expect(screen.getByText(/工程已更新，当前输入已保留/)).toBeVisible()
    return
  }
  expect(screen.queryByText(/工程已更新，当前输入已保留/)).toBeNull()
  expect(read()).toEqual(['本期 18 人', '周六前确认，周六补录'])
  expect(owner.read().undoDepth).toBe(before + 2)
  expect(read(await scope.history('undo'))[1]).toBe('周五前确认，周五补录')
}, 20000)

it('prevents a read-only author from opening or editing the unplaced Word original', async () => {
  const { scope, read, mount } = await originals()
  const before = scope.owner.read().undoDepth
  mount(false)(word)
  await screen.findByText(/当前工程只读/, {}, { timeout: 5000 })
  const edits = [{ type: 'paragraph', index: 1, text: '周六前确认' }]
  await expect(executeGlxOffice(scope.session, 'office.edit', { path: word,
    content: { format: 'docx', edits } },
    { writable: false, expectedRevision: scope.session.revision })).rejects.toThrow('只读')
  expect(scope.owner.read().undoDepth).toBe(before)
  expect(read()).toEqual(['本期 18 人', '周五前确认'])
  cleanup()
  await scope.edit(word, edits)
  expect(read()).toEqual(['本期 18 人', '周六前确认'])
  expect(scope.owner.read().undoDepth).toBe(before + 1)
  await scope.edit(book, [{ sheet, cell: 'B1', value: 29 }])
  expect(read()).toEqual(['本期 29 人', '周六前确认'])
  expect(read(await scope.history('undo'))).toEqual(['本期 18 人', '周六前确认'])
  expect(read(await scope.history('undo'))).toEqual(['本期 18 人', '周五前确认'])
  expect(scope.snapshot().canvas.blocks).toEqual([])
}, 20000)
