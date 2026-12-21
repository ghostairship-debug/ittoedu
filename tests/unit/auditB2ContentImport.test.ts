// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { wordBodyHtml } from '../../src/renderer/composition/officePreviewWord'
import { inspectWord, wordFixture as docx } from '../helpers/nativeWordFixture'
import { documentMathOmml, OMML_NAMESPACE } from '../../src/shared/document/omml'
import { parseDocumentMath, describeDocumentMath } from '../../src/shared/document/math'

const view = { format: 'docx' as const, assetId: 'math.docx' }

it('CA-001 retains inline and pure OMML formulas through native Word edits, reopen and rendering', async () => {
  const formulas = ['x+1=2', '\\frac{x+1}{2}', '\\sqrt[3]{x}', '{x+1}_{i}^{2}', '\\sum\\limits_{i=1}^{n}{i+1}', '\\left\\{\\begin{matrix}x&1\\\\y&2\\end{matrix}\\right.', '\\begin{aligned}x&=1\\\\y&=2\\end{aligned}']
  const imported = docx(
    `<w:p><w:r><w:rPr><w:b/><w:color w:val="112233"/><w:sz w:val="36"/></w:rPr><w:t>求解：</w:t></w:r>${documentMathOmml(formulas[0])}<w:r><w:t>，说明保留。</w:t></w:r></w:p>`
    + formulas.slice(1).map(latex => `<w:p>${documentMathOmml(latex, true)}</w:p>`).join(''),
  )
  const before = inspectWord(imported)
  expect(before.paragraphs[0].runs).toMatchObject([
    { text: '求解：', style: { bold: true, color: '112233', fontSize: 18 } }, { text: '，说明保留。' },
  ])
  const saved = await applyOfficeContent(imported, { format: 'docx', operation: 'edit', edits: [
    { type: 'insertParagraph', after: formulas.length - 1, text: '解题记录' },
  ] })
  const reopened = inspectWord(saved.bytes)
  expect(reopened.paragraphs.slice(0, -1)).toEqual(before.paragraphs)
  const html = wordBodyHtml(reopened, view)
  const preview = new DOMParser().parseFromString(html, 'text/html')
  expect(preview.querySelectorAll('math')).toHaveLength(formulas.length)
  expect(preview.body.textContent).toMatch(/求解：.+，说明保留。/)
  expect(reopened.paragraphs.at(-1)?.text).toBe('解题记录')
  formulas.forEach((formula, i) => {
    const math = reopened.paragraphs[i].equations![0]
    expect(math.accessibleText).toBe(describeDocumentMath(parseDocumentMath(formula)))
    expect(documentMathOmml(math.latex!)).toContain('<m:oMath>')
  })
})

it('CA-001 reports unsupported formulas and preserves native OMML and surrounding text on write', async () => {
  const unsupported = '<m:oMath><m:acc><m:accPr><m:chr m:val="ˆ"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc></m:oMath>'
  const foreign = '<m:oMath><m:r><m:t>x</m:t><w:t>不可吞</w:t></m:r></m:oMath>'
  const hiddenLimits = '<m:oMath><m:nary><m:naryPr><m:chr m:val="∑"/><m:subHide/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub><m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary></m:oMath>'
  const imported = docx(`<w:p><w:r><w:t>前文</w:t></w:r>${unsupported}<w:r><w:t>后文</w:t></w:r>${documentMathOmml('y=2')}${foreign}${hiddenLimits}</w:p><w:p><w:r><w:t>结论</w:t></w:r></w:p>`)
  const saved = await applyOfficeContent(imported, { format: 'docx', operation: 'edit', edits: [
    { type: 'paragraph', index: 1, text: '结论已修订' },
  ] })
  const doc = inspectWord(saved.bytes), warnings: string[] = []
  expect(doc.paragraphs[0].equations?.map(eq => eq.latex)).toEqual([undefined, 'y=2', undefined, undefined])
  const html = wordBodyHtml(doc, view, warning => warnings.push(warning))
  expect(html).toContain('前文')
  expect(html).toContain('后文')
  expect(html).toContain('结论已修订')
  expect(warnings.filter(message => message.includes('公式'))).toHaveLength(3)
  const pkg = new OfficePackage(saved.bytes)
  const equations = descendants(pkg.xml(pkg.main()), OMML_NAMESPACE, 'oMath')
  expect(descendants(equations[0], OMML_NAMESPACE, 'acc')).toHaveLength(1)
  expect(descendants(equations[2], NS.word, 't')[0].textContent).toBe('不可吞')
  expect(descendants(equations[3], OMML_NAMESPACE, 'subHide')).toHaveLength(1)
})

it('CA-001 respects explicit Office math on/off values for degree hiding and alignment marks', () => {
  const run = (text: string, properties = '') => `<m:r>${properties}<m:t>${text}</m:t></m:r>`
  const radical = (properties: string) => `<m:oMath><m:rad><m:radPr>${properties}</m:radPr><m:deg>${run('3')}</m:deg><m:e>${run('x')}</m:e></m:rad></m:oMath>`
  const aligned = `<m:oMath><m:eqArr><m:e>${run('x')}${run('=', '<m:rPr><m:aln m:val="0"/></m:rPr>')}${run('1')}</m:e></m:eqArr></m:oMath>`
  const imported = inspectWord(docx(`<w:p>${radical('<m:degHide/>')}${radical('<m:degHide m:val="0"/>')}${aligned}</w:p>`))
  expect(imported.paragraphs[0].equations?.map(eq => eq.latex)).toEqual(['\\sqrt{x}', '\\sqrt[3]{x}', '\\begin{aligned}x=1&\\end{aligned}'])
})

it('CA-001 keeps math in continuation cells of a vertical Word merge', () => {
  const cell = (properties: string, content: string) => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p>${content}</w:p></w:tc>`
  const imported = inspectWord(docx(`<w:tbl><w:tblGrid><w:gridCol/></w:tblGrid><w:tr>${cell('<w:vMerge w:val="restart"/>', '<w:r><w:t>公式</w:t></w:r>')}</w:tr><w:tr>${cell('<w:vMerge/>', documentMathOmml('x=1'))}</w:tr></w:tbl>`))
  expect(imported.paragraphs.map(p => p.equations?.[0]?.latex)).toEqual([undefined, 'x=1'])
  expect(imported.body?.[0]).toMatchObject({ type: 'table', cellProperties: [[{ rowspan: 2 }], [{ skip: true }]] })
})

it('CA-002 consumes the actual ilvl format and the current numbering instance override', () => {
  const paragraph = (numId: string, level: string, text: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const level = (index: number, format: string) => `<w:lvl w:ilvl="${index}"><w:numFmt w:val="${format}"/></w:lvl>`
  const numbering = `<w:abstractNum w:abstractNumId="A">${level(0, 'decimal')}${level(1, 'bullet')}</w:abstractNum><w:abstractNum w:abstractNumId="B">${level(0, 'bullet')}${level(1, 'decimal')}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="A"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="B"/></w:num>'
    + `<w:num w:numId="3"><w:abstractNumId w:val="A"/><w:lvlOverride w:ilvl="1">${level(1, 'decimal')}</w:lvlOverride></w:num>`
    + '<w:num w:numId="4"><w:abstractNumId w:val="A"/><w:lvlOverride w:ilvl="1"><w:startOverride w:val="4"/></w:lvlOverride></w:num>'
  const imported = inspectWord(docx(paragraph('1', '0', '一级数字') + paragraph('1', '1', '二级符号') + paragraph('2', '0', '一级符号') + paragraph('2', '1', '二级数字') + paragraph('3', '1', '实例覆盖数字') + paragraph('4', '1', '只覆盖起始序号'), numbering))
  expect(imported.paragraphs.map(p => p.style?.list)).toEqual(['decimal', 'bullet', 'bullet', 'decimal', 'decimal', 'bullet'])
  expect(imported.paragraphs.map(p => p.style?.listLevel)).toEqual([0, 1, 0, 1, 1, 1])
  expect(imported.paragraphs.at(-1)?.numbering?.start).toBe(4)
})
