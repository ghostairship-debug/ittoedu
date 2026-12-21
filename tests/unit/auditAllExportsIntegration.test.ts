import { expect, it } from 'vitest'
import { DOMSerializer } from 'prosemirror-model'
import { renderDocumentText } from '../../src/shared/document/render'
import { documentEditorSchema } from '../../src/renderer/document/editorSchema'
import { buildFlowRichTextHtml } from '../../src/shared/flowRichText'
import { splitHtmlSections } from '../../src/main/workbench/htmlImport/splitHtmlSections'

it('CA093: relative links survive semantic and editable DOM consumers while unsafe links remain inert', () => {
  for (const href of ['./guide.html', '../notes.html#lesson']) {
    const root = document.createElement('div'); root.innerHTML = renderDocumentText({ inlines: [{ type: 'text', text: '阅读', link: { href } }] })
    expect(root.querySelector('a')?.getAttribute('href')).toBe(href)
    const mark = documentEditorSchema.marks.link!.create({ href }), editor = document.createElement('div')
    editor.append(DOMSerializer.fromSchema(documentEditorSchema).serializeFragment(documentEditorSchema.nodes.paragraph!.create({}, documentEditorSchema.text('阅读', [mark])).content))
    expect(editor.querySelector('a')?.getAttribute('href')).toBe(href)
  }
  expect(renderDocumentText({ inlines: [{ type: 'text', text: '阅读', link: { href: 'javascript:alert(1)' } }] })).not.toContain('<a')
})

it('CA105: cross-section anchors retain one usable document, while same-section anchors keep ordinary pagination', () => {
  const source = '<html><body><section id="one"><h1>第一段</h1><a href="#%E4%BA%8C">下一段</a></section><section id="二"><h1>第二段</h1></section></body></html>'
  for (const mode of ['auto', 'sections'] as const) expect(splitHtmlSections(source, mode)).toMatchObject({ mode: 'whole', sections: [{ html: source }] })
  expect(splitHtmlSections(source.replace('#%E4%BA%8C', '#one')).mode).toBe('sections')
})

it('CA116: contiguous same-style Unicode text becomes one naturally wrapping span; boundaries remain intact', () => {
  const text = '甲😀'.repeat(1000), root = document.createElement('div')
  root.innerHTML = buildFlowRichTextHtml(text, [{ start: 0, end: 2000, style: { color: '#123', underline: true } }])
  expect(root.querySelectorAll('span')).toHaveLength(1)
  expect(root.textContent).toBe(text)
  expect(root.innerHTML).not.toContain('inline-block')
  root.innerHTML = buildFlowRichTextHtml('甲\n乙丙', [{ start: 0, end: 3, style: { baseline: 0.2 } }, { start: 3, end: 4, style: { baseline: -0.1 } }])
  expect(root.querySelectorAll('span')).toHaveLength(3)
  expect(root.querySelectorAll('br')).toHaveLength(1)
})
