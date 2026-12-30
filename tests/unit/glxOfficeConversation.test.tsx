// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { TextSelection } from 'prosemirror-state'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { executeGlxOffice } from '../../src/main/workbench/glx/GlxOffice'
import { applyOfficeContentOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { GlxOfficeEditor } from '../../src/renderer/glx/GlxOfficeEditor'
import { GlxAiDocument } from '../../src/renderer/glx/useGlxAiFocus'
import { glxFocusReferences } from '../../src/renderer/glx/glxAiFocus'
import { workbenchSelection } from '../../src/renderer/workbench/SelectionContextController'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import { captureGlxOfficeConversation, mergeGlxOfficeContext, officeQuoteCaption } from '../../src/renderer/documentFiles/office/glxOfficeConversation'
import { executionFileContextSchema } from '../../src/shared/workbench/fileContext'
import { acpOfficeOnlyIssue, officeOnlyIssue, restoreOfficeOnly } from '../../src/shared/workbench/executionDesktop'
import { wholeDocumentReference } from '../../src/renderer/workbench/composerReferences'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

const browserArray = globalThis.Uint8Array
const scroll = HTMLElement.prototype.scrollIntoView
beforeEach(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(920)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(380)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  onTestFinished(() => {
    cleanup()
    globalThis.Uint8Array = browserArray
    HTMLElement.prototype.scrollIntoView = scroll
    vi.restoreAllMocks()
  })
})

it('keeps the complete replacement selected when a Word rewrite changes its length', () => {
  const doc = (text: string) => ({ format: 'docx' as const, paragraphs: [{ index: 0, text }], tables: [] })
  const host = document.body.appendChild(document.createElement('div'))
  const editor = createWordEditor(host, doc('前文原句后文'), {
    changed: vi.fn(), selection: vi.fn(), composition: vi.fn(), error: vi.fn(), history: vi.fn(), save: vi.fn(), stage: vi.fn(),
  })
  try {
    const { view } = editor
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 5, 3)))
    for (const result of ['这是一段更清楚的改写', '新句']) {
      editor.reset(doc('前文' + result + '后文'))
      expect(view.state.doc.textBetween(view.state.selection.from, view.state.selection.to)).toBe(result)
      expect(view.state.selection.anchor).toBeGreaterThan(view.state.selection.head)
    }
  } finally { editor.destroy(); host.remove() }
})

async function editor(path: string, bytes: Uint8Array, point: { x: number; y: number; page?: number; cell?: string; paragraph?: number }) {
  const h = await glxOfficeSession({ [path]: bytes })
  const { documentId, epoch } = h
  const project = h.snapshot(), pageId = project.deck.pages[0].id
  const placement = { id: 'embedded', pageId, path, shared: true, frame: { x: 0, y: 0, w: 300, h: 150, z: 1 } }
  project.canvas.blocks.push(placement)
  vi.spyOn(workbenchSelection, 'prepare').mockImplementation(async () => h.owner.read())
  const view = () => <GlxAiDocument.Provider value={documentId}>
    <GlxOfficeEditor path={path} project={project} pageId={pageId} placement={placement} point={point} onClose={() => {}}
      bytes={h.bytes(path)} revision={h.session.revision} inspect={async () => h.read(path)}
      edit={async (input, expectedRevision) => (await executeGlxOffice(h.session, 'office.edit', input, { expectedRevision })).data} />
  </GlxAiDocument.Provider>
  const { rerender, unmount } = render(view())
  const scope = await screen.findByLabelText('AI 引用范围', {}, { timeout: 7000 })
  const setScope = (value: string) => fireEvent.change(scope, { target: { value } })
  const refs = () => glxFocusReferences(project, { documentId, epoch, revision: h.session.revision, writable: [{ kind: 'document' }] },
    workbenchSelection.getGlxFocus(documentId)!, { pageId, blockIds: [placement.id] })
  const capture = async () => {
    const prepare = captureGlxOfficeConversation(refs())
    expect(prepare).toBeTypeOf('function')
    return executionFileContextSchema.parse(await prepare!())
  }
  return { h, refs, capture, setScope, refresh: () => rerender(view()), unmount }
}

it('takes the active GLX cell through a real scoped Office run, follows the next revision, compares and undoes it', async () => {
  const path = '班级.xlsx', sheet = '原表'
  const { bytes } = await applyOfficeContentOffThread(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '说明', rows: [['说明']] }, { name: sheet, rows: [['班级', '人数'], ['甲', 42]] }] })
  const { h, refs, capture, setScope, refresh, unmount } = await editor(path, bytes, { x: 0, y: 0, page: 1, cell: 'B2' })
  expect(await screen.findByLabelText('原表!B2')).toHaveValue('42')
  const first = refs()
  expect(officeQuoteCaption(first[0])).toMatchObject({ name: path, caption: '原表!B2' })
  expect(captureGlxOfficeConversation([])).toBeUndefined()
  expect(captureGlxOfficeConversation([...first, ...first])).toBeUndefined()
  setScope('only')
  expect(captureGlxOfficeConversation(first)).toBeUndefined()
  const context = await capture()
  const card = context.officeCard!
  expect(card).toMatchObject({ path: 'project:' + path, restrictToSelection: true, selection: { format: 'xlsx', range: 'B2', sheet } })
  const quoted = refs()
  expect(quoted[0].officeOnly).toEqual({ path: card.path, selection: card.selection })
  expect(officeOnlyIssue(quoted, context)).toBeUndefined()
  expect(officeOnlyIssue(quoted)).toContain('仅修改选区')
  expect(acpOfficeOnlyIssue(quoted)).toContain('仅修改选区')
  expect(officeOnlyIssue([wholeDocumentReference(quoted[0])])).toBeUndefined()
  expect(officeOnlyIssue(first)).toBeUndefined()
  expect(acpOfficeOnlyIssue(first)).toBeUndefined()
  const legacy = [{ ...quoted[0], officeOnly: undefined }]
  expect(officeOnlyIssue(legacy)).toContain('仅修改选区')
  expect(officeOnlyIssue(legacy, context)).toContain('仅修改选区')
  expect(restoreOfficeOnly(legacy, context)).toEqual(quoted)
  const merged = mergeGlxOfficeContext({ references: [{ path: '资料.txt', scope: 'file', pinned: true }], openFiles: [] }, context)
  expect(merged.references.map(ref => ref.path)).toEqual([card.path, '资料.txt'])
  const runId = randomUUID(), tools = h.host.tools
  await tools.beginRun({ runId, actor: 'agent', documents: [{ documentId: h.documentId, writable: [{ kind: 'document' }] }],
    projectOfficeCard: card, fileAccess: { permission: 'workspace', workspaceRoot: h.root } })
  try {
    expect(await tools.execute(runId, randomUUID(), { name: 'office.inspect', input: { path: card.path } })).toMatchObject({ kind: 'read' })
    const edit = (cell: string) => tools.execute(runId, randomUUID(), { name: 'office.edit', input: {
      path: card.path, content: { format: 'xlsx', edits: [{ sheet, cell, value: 63 }] },
    } })
    expect(await edit('A2')).toMatchObject({ kind: 'error' })
    const accepted = await edit('B2')
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ kind: 'read', data: { applied: true } })
  } finally { await tools.stop(runId) }
  refresh()
  await waitFor(() => expect(screen.getByLabelText('原表!B2')).toHaveValue('63'), { timeout: 5000 })
  const next = (await capture()).officeCard!
  expect(next.fileVersion).not.toBe(card.fileVersion)
  expect(next.selection).toEqual(card.selection)
  fireEvent.click(screen.getByRole('button', { name: '查看修改' }))
  const comparison = within(screen.getByLabelText('原件修改对照'))
  expect(comparison.getByText('42')).toBeTruthy()
  expect(comparison.getByText('63')).toBeTruthy()
  setScope('page')
  expect((await capture()).references[0]).toMatchObject({ scope: 'sheet', focus: { sheet } })
  setScope('file')
  expect((await capture()).references[0].scope).toBe('file')
  setScope('lesson')
  expect(refs()[0].displayLabel).toContain('原件与课件联动 · 第 1 页')
  await h.history('undo')
  refresh()
  await waitFor(() => expect(screen.getByLabelText('原表!B2')).toHaveValue('42'), { timeout: 5000 })
  const last = refs()
  unmount()
  expect(captureGlxOfficeConversation(last)).toBeUndefined()
}, 20000)

it('keeps the opened Word paragraph through assistant focus and writes an anchored comment to the original', async () => {
  const { bytes } = await applyOfficeContentOffThread(undefined, { operation: 'create', format: 'docx',
    blocks: [{ type: 'paragraph', text: '标题' }, { type: 'paragraph', text: '这段内容需要改写' }] })
  const path = '范文.docx'
  const { h, capture, refs, setScope, refresh } = await editor(path, bytes, { x: 0, y: 0, paragraph: 1 })
  screen.getByLabelText('AI 引用范围').focus()
  setScope('only')
  const card = (await capture()).officeCard!
  expect(card.selection).toEqual({
    format: 'docx', start: { paragraph: 1, offset: 0 }, end: { paragraph: 1, offset: 8 }, wholeParagraphs: [1],
  })
  const quoted = refs()
  expect(quoted[0].officeOnly?.selection).toEqual(card.selection)
  expect(officeOnlyIssue(quoted, { references: [], openFiles: [], officeCard: { ...card,
    selection: { format: 'docx', start: { paragraph: 1, offset: 0 }, end: { paragraph: 1, offset: 4 } },
  } })).toContain('仅修改选区')
  const add = (index: number) => executeGlxOffice(h.session, 'office.edit', {
    path, content: { format: 'docx', edits: [{ type: 'addComment', index, from: 2, to: 4, text: '建议加入例子' }] },
  }, { card, expectedRevision: h.session.revision })
  await expect(add(0)).rejects.toThrow(/选区/)
  await add(1)
  refresh()
  fireEvent.click(screen.getByRole('button', { name: 'Word 批注' }))
  const comments = within(screen.getByRole('complementary', { name: 'Word 批注' }))
  expect(await comments.findByText('建议加入例子', {}, { timeout: 5000 })).toBeTruthy()
  fireEvent.click(comments.getByRole('button', { name: '编辑' }))
  fireEvent.change(comments.getByLabelText('批注内容'), { target: { value: '再加入一个例子' } })
  fireEvent.click(comments.getByRole('button', { name: '保存批注' }))
  await waitFor(() => expect(comments.getByLabelText('批注内容')).toHaveValue(''), { timeout: 5000 })
  expect((await h.read(path)).inspection).toMatchObject({
    format: 'docx', comments: [{ index: 1, from: 2, to: 4, text: '再加入一个例子' }],
  })
  fireEvent.click(screen.getByRole('button', { name: '查看修改' }))
  expect(screen.getByLabelText('原件修改对照')).toHaveTextContent('再加入一个例子')
}, 18000)
