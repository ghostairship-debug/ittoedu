import { TextSelection } from 'prosemirror-state'
import { expect, it } from 'vitest'
import { createLayoutEditor } from '../../src/renderer/document/editorSession'
import { fromEditorDocument } from '../../src/renderer/document/documentAdapter'
import type { DocumentBlock, FlowTextContent } from '../../src/shared/document/content'
import { emptyDocumentResources } from '../../src/shared/document/resources'

function setup(inlines: FlowTextContent['inlines']) {
  const host = document.createElement('div')
  document.body.append(host)
  const blocks: DocumentBlock[] = [
    { type: 'paragraph', id: 'body', content: { inlines } },
    { type: 'paragraph', id: 'destination', content: { inlines: [{ type: 'text', text: '目标' }] } },
  ]
  const messages: string[] = []
  const editor = createLayoutEditor(host, { document: { resources: emptyDocumentResources(), content: { blocks } },
    revision: '1', undo() {}, redo() {}, change() { return true }, diagnostic(message) { messages.push(message) } })
  const current = () => fromEditorDocument(editor.view.state.doc).blocks
  return { host, editor, messages, current }
}

it('removes only the selected repeated character and its range mark', async () => {
  const { host, editor, messages, current } = setup([
    { type: 'text', text: '甲' }, { type: 'text', text: '甲', rangeIds: ['note'] }, { type: 'text', text: '甲' },
  ])
  try {
    const { view } = editor
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 2, 3)).deleteSelection())
    expect(await editor.drain()).toBe(true)
    expect(messages).toEqual([])
    expect(current()[0]).toEqual({ id: 'body', type: 'paragraph', content: { inlines: [{ type: 'text', text: '甲甲' }] } })
  } finally { editor.destroy(); host.remove() }
})

it('keeps a partial rich selection and formula intact through actual copy, cut and paste events', async () => {
  const formula = { type: 'math' as const, formulaId: 'eq', latex: 'x^2', accessibleText: 'x平方', style: { fontSize: 26 } }
  const marked = { type: 'text' as const, text: '甲', style: { bold: true } }
  const linked = { type: 'text' as const, text: '乙', link: { href: 'https://example.com' } }
  const { host, editor, messages, current } = setup([
    { type: 'text', text: '前' }, marked, formula, linked, { type: 'text', text: '后' },
  ])
  const values = new Map<string,string>(), clipboardData = { setData: (type:string,value:string) => values.set(type,value), getData: (type:string) => values.get(type) ?? '', types: [] }
  const event = (type:string) => { const value = new Event(type,{bubbles:true,cancelable:true}); Object.defineProperty(value,'clipboardData',{value:clipboardData}); editor.view.dom.dispatchEvent(value); return value }
  try {
    editor.setInputActive(true)
    editor.view.dispatch(editor.view.state.tr.setSelection(TextSelection.create(editor.view.state.doc,2,5)))
    expect(event('copy').defaultPrevented).toBe(true)
    expect(values.has('application/x-cw-document-slice')).toBe(true)
    expect(event('cut').defaultPrevented).toBe(true)
    expect(await editor.drain()).toBe(true)
    expect(current()[0]).toMatchObject({ content: { inlines: [{ type: 'text', text: '前后' }] } })
    const { view } = editor
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 1)))
    expect(event('paste').defaultPrevented).toBe(true)
    expect(await editor.drain()).toBe(true)
    expect(messages).toEqual([])
    expect(current()[1]).toMatchObject({ id: 'destination', content: { inlines: [
      { type: 'text', text: '目标' }, marked, formula, linked,
    ] } })
  } finally { editor.destroy(); host.remove() }
})
