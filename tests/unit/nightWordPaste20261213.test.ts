import { expect, it, vi } from 'vitest'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { createWordEditor } from '../../src/renderer/documentFiles/office/wordEditorKernel'
import type { WordEdit } from '../../src/renderer/documentFiles/office/wordEditorModel'

it('keeps inherited paragraph spacing, em indents and list alignment when pasted HTML is reopened as Word', async () => {
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '' }] })
  const source = inspectOfficeContent(bytes, 'docx')
  if (source.format !== 'docx') throw new Error('Expected Word')
  const changed = vi.fn<(edits: WordEdit[]) => void>(), error = vi.fn()
  const editor = createWordEditor(document.createElement('div'), source, {
    changed, error, selection: vi.fn(), composition: vi.fn(), stage: vi.fn(), save: vi.fn(), history: vi.fn(),
  })
  try {
    editor.view.setProps({ handleScrollToSelection: () => true })
    editor.view.pasteHTML([
      '<div style="font-size:12pt;line-height:150%;text-indent:2em">',
      '<p>正文</p><p style="font-size:9pt">小字</p>',
      '<p style="line-height:1.25em;text-indent:0">独立行距</p>',
      '<ul align="right" style="text-indent:-1em"><li>项目</li><li><p align="center">居中</p></li></ul>',
      '</div>',
    ].join(''), new Event('paste') as ClipboardEvent)
    expect(error).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledOnce()
    const saved = await applyOfficeContent(bytes, { format: 'docx', operation: 'edit', edits: changed.mock.calls[0][0] })
    const reopened = inspectOfficeContent(saved.bytes, 'docx')
    if (reopened.format !== 'docx') throw new Error('Expected Word')
    expect(reopened.paragraphs).toMatchObject([
      { text: '正文', style: { firstLineIndent: 24, lineSpacing: 1.5 } },
      { text: '小字', style: { firstLineIndent: 24, lineSpacing: 2 } },
      { text: '独立行距', style: { firstLineIndent: 0, lineSpacing: 1.25 } },
      { text: '项目', style: { list: 'bullet', alignment: 'right', firstLineIndent: -12, lineSpacing: 1.5 } },
      { text: '居中', style: { list: 'bullet', alignment: 'center', firstLineIndent: -12, lineSpacing: 1.5 } },
    ])
  } finally { editor.destroy() }
})
