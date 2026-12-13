import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordEdit } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { buildFlowDocx } from '../../src/renderer/export/course/flowDocx'
import type { PublishedFlowSurface } from '../../src/shared/publishedCourseTypes'

function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected a Word document')
  return result
}

function openList() {
  const item = (id: string, text: string) => ({ id, content: { inlines: [{ type: 'text' as const, text }] } })
  const surface: PublishedFlowSurface = {
    id: 'lesson', type: 'flow', title: '练习', layout: { readingWidth: 760, wideContentWidth: 960 }, surfaceLayerItems: [],
    blocks: [
      { id: 'a', type: 'list', ordered: true, start: 7, items: [item('a1', '甲'), item('a2', '乙')] },
      { id: 'b', type: 'list', ordered: true, start: 0, items: [item('b1', '独立')] },
    ],
  }
  let { bytes } = buildFlowDocx(surface)
  const source = inspect(bytes), first = source.paragraphs.find(p => p.text === '甲')!
  const host = document.createElement('div')
  document.body.appendChild(host)
  const edits: WordEdit[] = [], error = vi.fn()
  const editor = createWordEditor(host, source, {
    changed: changes => edits.push(...changes), error, selection: vi.fn(), composition: vi.fn(),
    stage: vi.fn(), save: vi.fn(), history: vi.fn(),
  })
  editor.view.setProps({ handleScrollToSelection: () => true })
  const numbers = () => Array.from(host.querySelectorAll<HTMLElement>('.office-word-list-decimal'), element => element.dataset.wordNumber)
  const save = async () => {
    expect(error).not.toHaveBeenCalled()
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: edits.splice(0) })
    bytes = saved.bytes
    const result = inspect(bytes)
    editor.reset(result)
    return result.paragraphs.slice(first.index)
  }
  const close = () => { editor.destroy(); host.remove() }
  return { editor, first, numbers, save, close }
}

it('keeps the original counter when indenting a Flow list item and outdenting it after Word reopen', async () => {
  const { editor, first, numbers, save, close } = openList()
  const tab = (shiftKey = false) => {
    editor.focusParagraph(first.index + 1)
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }))
  }
  try {
    tab()
    expect(numbers()).toEqual(['7', '1', '0'])
    const nested = await save()
    expect(numbers()).toEqual(['7', '1', '0'])
    expect(nested[1]).toMatchObject({ text: '乙', style: { list: 'decimal', listLevel: 1 }, numbering: { numId: first.numbering!.numId } })
    tab(true)
    expect(numbers()).toEqual(['7', '8', '0'])
    const restored = await save()
    expect(restored[1].numbering).toEqual(first.numbering)
    expect(numbers()).toEqual(['7', '8', '0'])
  } finally { close() }
})

it('pastes several plain lines into an existing numbered item without creating a new counter', async () => {
  const { editor, first, numbers, save, close } = openList()
  try {
    editor.focusParagraph(first.index, 1)
    editor.view.pasteText('前\r\n中\n后', new Event('paste') as ClipboardEvent)
    const beforeSave = numbers()
    const reopened = await save()
    expect(reopened.map(p => p.text)).toEqual(['甲前', '中', '后', '乙', '独立'])
    expect(numbers()).toEqual(['7', '8', '9', '10', '0'])
    expect(beforeSave).toEqual(numbers())
    expect(reopened.slice(0, 4).map(p => p.numbering)).toEqual(Array(4).fill(first.numbering))
  } finally { close() }
})
