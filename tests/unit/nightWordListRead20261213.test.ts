import { joinBackward } from 'prosemirror-commands'
import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { importFlowDocument } from '../../src/main/workbench/office/flowDocumentImport'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordEdit } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordSearchHighlights } from '../../src/renderer/documentFiles/office/wordFindReplace'
import { buildFlowDocx } from '../../src/renderer/export/course/flowDocx'
import type { PublishedFlowSurface } from '../../src/shared/publishedCourseTypes'

function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected a Word document')
  return result
}

function open(bytes: Uint8Array) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const edits: WordEdit[] = [], error = vi.fn()
  const source = inspect(bytes)
  const editor = createWordEditor(host, source, {
    changed: changes => edits.push(...changes), error, selection: vi.fn(), composition: vi.fn(),
    stage: vi.fn(), save: vi.fn(), history: vi.fn(),
  })
  editor.view.setProps({ handleScrollToSelection: () => true })
  const numbers = () => Array.from(host.querySelectorAll<HTMLElement>('.office-word-list-decimal'), element => element.dataset.wordNumber)
  const key = (key: string) => editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  const close = () => { editor.destroy(); host.remove() }
  return { editor, source, edits, numbers, key, error, close }
}

it('reopens independent Flow counters and renumbers only the split or joined list, including after native writes', async () => {
  const item = (id: string, text: string) => ({ id, content: { inlines: [{ type: 'text' as const, text }] } })
  const surface: PublishedFlowSurface = {
    id: 'lesson', type: 'flow', title: '练习', layout: { readingWidth: 760, wideContentWidth: 960 }, surfaceLayerItems: [],
    blocks: [
      { id: 'a', type: 'list', ordered: true, start: 7, items: [item('a1', '第七题'), item('a2', '第八题')] },
      { id: 'b', type: 'list', ordered: true, items: [item('b1', '重新开始')] },
      { id: 't', type: 'table', columns: [{ id: 'n', header: item('h', '数值').content }], rows: [{ id: 'r', cells: { n: item('v', '0').content } }] },
      { id: 'c', type: 'list', ordered: true, start: 0, items: [item('c1', '从零计数')] },
    ],
  }
  const { bytes } = buildFlowDocx(surface)
  const { editor, source, edits, numbers, key, error, close } = open(bytes)
  try {
    const first = source.paragraphs.find(p => p.text === '第七题')!
    editor.focusParagraph(first.index, first.text.length)
    editor.view.setProps({ decorations: state => wordSearchHighlights(state, first.text, false, false) })
    expect(editor.view.dom.querySelector('.office-word-search-hit')?.textContent).toBe(first.text)
    expect(numbers()).toEqual(['7', '8', '1', '0'])
    editor.view.setProps({ decorations: undefined })
    expect(numbers()).toEqual(['7', '8', '1', '0'])
    expect(edits).toEqual([])
    key('Enter')
    editor.view.dispatch(editor.view.state.tr.insertText('插入题'))
    expect(error).not.toHaveBeenCalled()
    expect(numbers()).toEqual(['7', '8', '9', '1', '0'])
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: edits.splice(0) })
    editor.reset(inspect(saved.bytes))
    expect(numbers()).toEqual(['7', '8', '9', '1', '0'])
    editor.focusParagraph(first.index + 1)
    expect(joinBackward(editor.view.state, editor.view.dispatch)).toBe(true)
    expect(error).not.toHaveBeenCalled()
    expect(numbers()).toEqual(['7', '8', '1', '0'])
    const joined = await applyOfficeContent(saved.bytes, { format: 'docx', operation: 'edit', edits })
    const reopened = inspect(joined.bytes)
    expect(reopened.paragraphs[first.index].text).toBe('第七题插入题')
    editor.reset(reopened)
    expect(numbers()).toEqual(['7', '8', '1', '0'])
    const flow = await importFlowDocument('练习.docx', joined.bytes)
    expect(flow.blocks.flatMap(block => block.type === 'list' ? [[block.start ?? 1, block.items.length]] : []))
      .toEqual([[7, 2], [1, 1], [0, 1]])
  } finally { close() }
})

it('keeps one counter across ordinary paragraphs and restarts its children on the next parent', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: ['甲', '甲一', '说明', '甲二', '乙', '乙一'].map(text => ({ type: 'paragraph' as const, text })) })
  const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit',
    edits: [0, 1, 3, 4, 5].map(index => ({ type: 'paragraphStyle' as const, index, style: { list: 'decimal' as const, listLevel: index === 0 || index === 4 ? 0 : 1 } })) })
  const { editor, numbers, key, error, close } = open(saved.bytes)
  try {
    expect(numbers()).toEqual(['1', '1', '2', '2', '1'])
    editor.focusParagraph(4)
    key('Tab')
    expect(error).not.toHaveBeenCalled()
    expect(numbers()).toEqual(['1', '1', '2', '3', '4'])
  } finally { close() }
})
