// @vitest-environment jsdom
import { strToU8 } from 'fflate'
import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { wordBodyHtml } from '../../src/renderer/composition/officePreviewWord'
import { NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordEdit } from '../../src/renderer/documentFiles/office/wordEditorModel'

function inspect(bytes: Uint8Array) {
  const result = inspectOfficeContent(bytes, 'docx')
  if (result.format !== 'docx') throw new Error('Expected Word')
  return result
}

async function fixture() {
  const levels = [0, 1, 2, 1, 2, 0, 1, 2]
  const created = await applyOfficeContent(undefined, { format: 'docx', operation: 'create',
    blocks: levels.map((_, i) => ({ type: 'paragraph' as const, text: '第' + i + '段' })) })
  const listed = await applyOfficeContent(created.bytes, { format: 'docx', operation: 'edit',
    edits: levels.map((listLevel, index) => ({ type: 'paragraphStyle' as const, index, style: { list: 'decimal' as const, listLevel } })) })
  const numId = inspect(listed.bytes).paragraphs[0].numbering!.numId
  const pkg = new OfficePackage(listed.bytes)
  // A bullet parent, a continuous sequence beginning at 5, then a sublist
  // that should restart only at that bullet parent (one-based level 1).
  pkg.setBinary('word/numbering.xml', strToU8(`<w:numbering xmlns:w="${NS.word}">
    <w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>
      <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>
      <w:lvl w:ilvl="1"><w:start w:val="5"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%2."/></w:lvl>
      <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="0"/><w:lvlText w:val="%3."/></w:lvl>
    </w:abstractNum>
    <w:num w:numId="${numId}"><w:abstractNumId w:val="0"/>
      <w:lvlOverride w:ilvl="2"><w:startOverride w:val="9"/>
        <w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlRestart w:val="1"/><w:lvlText w:val="%3."/></w:lvl>
      </w:lvlOverride>
    </w:num>
  </w:numbering>`))
  return pkg.save()
}

it('respects explicit list restarts through live splitting, native Word write, reopen and embedded preview', async () => {
  const bytes = await fixture(), edits: WordEdit[] = [], error = vi.fn()
  const host = document.createElement('div')
  const editor = createWordEditor(host, inspect(bytes), {
    changed: changes => edits.push(...changes), error, selection: vi.fn(), composition: vi.fn(),
    stage: vi.fn(), save: vi.fn(), history: vi.fn(),
  })
  const numbers = () => Array.from(host.querySelectorAll<HTMLElement>('.office-word-list-decimal'), p => Number(p.dataset.wordNumber))
  try {
    editor.view.setProps({ handleScrollToSelection: () => true })
    expect.soft(numbers()).toEqual([5, 9, 6, 10, 7, 9])
    editor.focusParagraph(2, 3)
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    editor.view.dispatch(editor.view.state.tr.insertText('新增'))
    expect(error).not.toHaveBeenCalled()
    const expected = [5, 9, 10, 6, 11, 7, 9]
    expect.soft(numbers()).toEqual(expected)
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits })
    const reopened = inspect(saved.bytes)
    expect(reopened.paragraphs[3].text).toBe('新增')
    editor.reset(reopened)
    expect.soft(numbers()).toEqual(expected)
    const preview = new DOMParser().parseFromString(wordBodyHtml(reopened, { format: 'docx', assetId: '练习.docx' }), 'text/html')
    expect(Array.from(preview.querySelectorAll<HTMLElement>('[data-word-number]'), node => Number(node.dataset.wordNumber)))
      .toEqual(expected)
  } finally { editor.destroy() }
})
