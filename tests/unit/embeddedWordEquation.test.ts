import { expect, it } from 'vitest'
import { EditorState } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { OMML_NAMESPACE } from '../../src/shared/document/omml'
import { wordBodyHtml } from '../../src/renderer/composition/officePreviewWord'
import { toWordEditorDocument, wordTransactionEdits } from '../../src/renderer/documentFiles/office/wordEditorModel'
import { wordImagePlugin } from '../../src/renderer/documentFiles/office/wordImagePlugin'

it('projects inline Word fractions at their original text offset without adding math text to the DOCX writer', async () => {
  const source = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: '速度' }, { type: 'paragraph', text: '另式' },
  ] })
  const parts = unzipSync(source.bytes)
  const equation = (body: string) => `<m:oMath xmlns:m="${OMML_NAMESPACE}">${body}</m:oMath>`
  const fraction = equation('<m:f><m:num><m:r><m:t>λ</m:t></m:r></m:num><m:den><m:r><m:t>T</m:t></m:r></m:den></m:f>')
  parts['word/document.xml'] = strToU8(strFromU8(parts['word/document.xml'])
    .replace('速度</w:t></w:r>', '速度</w:t></w:r>' + fraction + '<w:r><w:t>。</w:t></w:r>')
    .replace('另式</w:t></w:r>', '另式</w:t></w:r>' + equation('<m:groupChr/>')))
  const bytes = zipSync(parts)
  const inspect = (source: Uint8Array) => {
    const inspection = inspectOfficeContent(source, 'docx')
    if (inspection.format !== 'docx') throw new Error('expected Word')
    return inspection
  }
  const value = inspect(bytes)
  expect(value.paragraphs[0].text).toBe('速度。')
  const state = EditorState.create({ doc: toWordEditorDocument(value), plugins: [wordImagePlugin({})] })
  const view = new EditorView(document.createElement('div'), { state })
  try {
    const edit = state.tr.insertText('波', 1)
    view.dispatch(edit)
    const content = view.dom.querySelector('math')!.parentElement!.parentElement!
    expect(content.previousSibling?.textContent).toBe('波速度')
    expect(content.nextSibling?.textContent).toBe('。')
    const updated = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: wordTransactionEdits(edit) })
    const saved = inspect(updated.bytes)
    expect(saved.paragraphs[0].text).toBe('波速度。')
    const notices: string[] = []
    const body = new DOMParser().parseFromString(wordBodyHtml(saved, { format: 'docx', assetId: 'word' }, notice => notices.push(notice)), 'text/html').body
    expect(body.querySelector('mfrac')?.textContent).toBe('λT')
    expect(body.querySelector('[data-paragraph-index="0"]')?.firstChild?.textContent).toBe('波速度')
    expect(body.querySelector('[data-paragraph-index="1"]')?.textContent).toContain('此公式请在 Word 原件中查看')
    expect(notices).toHaveLength(1)
  } finally { view.destroy() }
})
