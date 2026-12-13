import { TextSelection } from 'prosemirror-state'
import { afterEach, expect, it, vi } from 'vitest'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import { plainDocumentText, type DocumentBlock } from '../../src/shared/document/content'
import { emptyDocumentResources } from '../../src/shared/document/resources'

const paragraph: DocumentBlock = { id: 'p', type: 'paragraph', textAlign: 'right', content: { inlines: [{ type: 'text', text: '前旧后' }] } }
let editor: ReturnType<typeof createLayoutEditor>
afterEach(() => editor.destroy())

function paste(data: { html?: string; text?: string }, options: { flow?: boolean; plain?: boolean; block?: DocumentBlock; caret?: boolean } = {}) {
  const change = vi.fn(() => true), diagnostic = vi.fn()
  editor = createLayoutEditor(document.createElement('div'), {
    document: { content: { blocks: [options.block ?? paragraph] }, resources: emptyDocumentResources() },
    revision: '1', presentation: options.flow ? 'flow' : undefined, change, diagnostic, undo() {}, redo() {},
  })
  editor.setInputActive(true)
  const { view } = editor
  view.setProps({ handleScrollToSelection: () => true })
  const from = view.state.doc.firstChild!.content.size ? 2 : 1
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, options.caret ? from : from + 1)))
  const event = new Event('paste', { cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) =>
    type === 'text/html' ? data.html ?? '' : type === 'text/plain' ? data.text ?? '' : '' } })
  if (options.plain) editor.requestPlainPaste()
  if (data.html) view.pasteHTML(data.html, event)
  else view.pasteText(data.text!, event)
  expect(diagnostic).not.toHaveBeenCalled()
  expect(change).toHaveBeenCalledOnce()
  return fromEditorDocument(view.state.doc).blocks
}

it('inserts an inline web fragment at a Flow paragraph caret without splitting the surrounding text', () => {
  const blocks = paste({ html: '<b>新</b>' }, { flow: true, caret: true })
  expect(blocks).toMatchObject([{ id: 'p', type: 'paragraph', textAlign: 'right', content: { inlines: [
    { text: '前' }, { text: '新', style: { bold: true } }, { text: '旧后' },
  ] } }])
})

it('replaces just the selected text with a single Word paragraph and keeps the destination alignment', () => {
  const blocks = paste({ html: '<p class="MsoNormal" style="text-align:center"><i>甲</i><br>乙</p>' })
  expect(blocks).toMatchObject([{ id: 'p', type: 'paragraph', textAlign: 'right', content: { inlines: [
    { text: '前' }, { text: '甲', style: { italic: true } }, { text: '\n乙后' },
  ] } }])
})

it('retains the source alignment when pasting an entire paragraph into an empty paragraph', () => {
  const blocks = paste({ html: '<p style="text-align:center">标题</p>' }, {
    block: { id: 'empty', type: 'paragraph', content: { inlines: [] } }, caret: true,
  })
  expect(blocks).toMatchObject([{ type: 'paragraph', textAlign: 'center', content: { inlines: [{ text: '标题' }] } }])
})

it.each([
  { flow: true, plain: false, text: '甲\r\n\r\n乙', expected: ['前甲', '', '乙后'] },
  { flow: false, plain: true, text: '\n甲\n\n\n乙\n', expected: ['前', '甲', '', '', '乙', '后'] },
])('preserves blank lines in a plain paragraph paste (explicit plain paste: $plain)', ({ flow, plain, text, expected }) => {
  const blocks = paste({ text, html: plain ? '<b>不应使用</b>' : undefined }, { flow, plain })
  expect(blocks.map(block => block.type === 'paragraph' && plainDocumentText(block.content))).toEqual(expected)
  expect(new Set(blocks.map(block => block.id)).size).toBe(blocks.length)
})

it('retains a structured HTML heading as a separate block', () => {
  const blocks = paste({ html: '<h2>小节</h2>' })
  expect(blocks).toMatchObject([{ type: 'paragraph' }, { type: 'heading', level: 2 }, { type: 'paragraph' }])
})

it('pastes literal blank lines inside an existing code block', () => {
  const blocks = paste({ text: '甲\n\n乙' }, { block: { id: 'code', type: 'code', code: '前旧后' } })
  expect(blocks).toMatchObject([{ type: 'code', code: '前甲\n\n乙后' }])
})
