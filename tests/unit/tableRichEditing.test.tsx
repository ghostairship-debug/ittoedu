import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { TextSelection } from 'prosemirror-state'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentSession } from '../../src/core/documents/DocumentSession'
import { MarkdownDriver } from '../../src/core/drivers/MarkdownDriver'
import { SharedDocumentEditor } from '../../src/renderer/document/SharedDocumentEditor'
import * as sessions from '../../src/renderer/document/editorSession'
import { blockHtml } from '../../src/shared/document/html'
import { serializeDocumentMarkdown, type MarkdownDocument } from '../../src/shared/document/markdown'
import { emptyDocumentResources } from '../../src/shared/document/resources'
import { htmlTable, readTable, tableSource } from '../helpers/markdownTable'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('formats part of a cell in the real rich editor and preserves the exact range in Markdown and HTML', async () => {
  const table = htmlTable('<tr><th>第一列</th><th>第二列</th></tr><tr><td>普通单元格</td><td>保留邻格</td></tr>')
  const source = tableSource(table)
  const driver = new MarkdownDriver(), model = driver.load(new TextEncoder().encode(source))
  const session = await DocumentSession.create({ documentId: 'doc', epoch: 'epoch', model,
    binding: { kind: 'untitled', suggestedName: 'table.md' } }, driver, { async append() {}, async save() { throw new Error('No physical save requested') } })
  const onChange = vi.fn(async (next: MarkdownDocument) => {
    const result = await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'bold', actor: 'human',
      baseRevision: session.read().revision, mutation: { type: 'command',
        command: { type: 'markdown.replace', source: serializeDocumentMarkdown(next, 'file') } } })
    return result.status === 'applied'
  })
  const factory = vi.spyOn(sessions, 'createLayoutEditor')
  const ui = render(<SharedDocumentEditor document={{ content: { blocks: [table] }, resources: emptyDocumentResources() }}
    revision="doc:0" onDraft={() => {}} target="file" onChange={onChange} onUndo={() => {}} onRedo={() => {}} />)
  const { view } = factory.mock.results.at(-1)!.value as ReturnType<typeof sessions.createLayoutEditor>
  let cell = -1
  view.state.doc.descendants((node, position) => { if (node.text === '普通单元格') cell = position })
  expect(cell).toBeGreaterThan(0)
  await act(async () => { view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, cell, cell + 2))) })
  await act(async () => fireEvent.click(within(ui.getByRole('toolbar', { name: '正文工具' })).getByRole('button', { name: '粗体' })))
  expect(onChange).toHaveBeenCalledOnce()
  const snapshot = await session.drain()
  expect(snapshot.undoDepth).toBe(1)
  const loaded = driver.load(driver.serialize(snapshot.model))
  if (loaded.kind !== 'markdown') throw new Error('Expected Markdown')
  const edited = readTable(loaded.source)
  const [first, second] = table.columns
  expect(edited.rows[0].cells[first.id].inlines).toMatchObject([{ text: '普通', style: { bold: true } }, { text: '单元格' }])
  expect(edited.rows[0].cells[second.id]).toEqual(table.rows[0].cells[second.id])
  const rendered = new DOMParser().parseFromString(blockHtml(edited, { assets: {}, packageName: id => id }), 'text/html')
  expect(rendered.querySelector('td strong')?.textContent).toBe('普通')
  expect(rendered.querySelector('td:nth-child(2)')?.textContent).toBe('保留邻格')
  expect(await session.execute({ documentId: 'doc', epoch: 'epoch', operationId: 'undo', actor: 'human',
    baseRevision: snapshot.revision, mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect(session.read().model).toEqual(model)
})
