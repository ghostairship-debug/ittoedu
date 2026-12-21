// @vitest-environment jsdom
import { joinBackward } from 'prosemirror-commands'
import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { wordBodyHtml } from '../../src/renderer/composition/officePreviewWord'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordEdit } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordSearchHighlights } from '../../src/renderer/documentFiles/office/wordFindReplace'
import { independentWordLists } from '../helpers/nativeWordFixture'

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

it('reopens independent Word counters and renumbers only the split or joined list, including after native writes', async () => {
  const bytes = independentWordLists()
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
    const preview = new DOMParser().parseFromString(wordBodyHtml(reopened, { format: 'docx', assetId: '练习.docx' }), 'text/html')
    expect(Array.from(preview.querySelectorAll<HTMLElement>('[data-word-number]'), node => Number(node.dataset.wordNumber)))
      .toEqual([7, 8, 1, 0])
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
