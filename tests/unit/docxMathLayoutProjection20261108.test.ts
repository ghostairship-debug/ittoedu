// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { projectDocxDisplayMath } from '../../src/main/workbench/office/docxMathLayoutProjection'
import { createWordPreviewConverter, WordLayoutRuntime } from '../../src/main/workbench/office/WordLayoutRuntime'
import type { runPythonProcess } from '../../src/main/workbench/compute/nativePythonProcess'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
const formula = '<m:oMath><m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:eastAsia="等线"/><w:sz w:val="30"/></w:rPr><m:t>x</m:t></m:r><m:r><m:t>=</m:t></m:r><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>'
const relationships = (body: string) => `<Relationships xmlns="${REL}">${body}</Relationships>`
const relation = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${R}/${kind}" Target="${target}"/>`
const doc = (body: string) => `<w:document xmlns:w="${W}" xmlns:m="${M}" xmlns:r="${R}" xmlns:x="urn:unknown"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`
const xml = (bytes: Uint8Array) => new DOMParser().parseFromString(strFromU8(bytes), 'application/xml')
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(directory => fs.rm(directory, { recursive: true, force: true }))) })
function fixture(body: string, styles = '', settings = '') {
  const parts: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>`),
    '_rels/.rels': strToU8(relationships(relation('main', 'officeDocument', 'word/document.xml'))),
    'word/_rels/document.xml.rels': strToU8(relationships(relation('styles', 'styles', 'styles.xml') + relation('settings', 'settings', 'settings.xml'))),
    'word/document.xml': strToU8(doc(body)),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${styles}</w:styles>`),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}" xmlns:m="${M}">${settings}</w:settings>`),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}" xmlns:m="${M}"><w:p>${formula}</w:p></w:hdr>`),
    'customXml/item1.xml': strToU8('<x:preserve xmlns:x="urn:opaque" value="unchanged">作者自有内容</x:preserve>'),
    'word/media/opaque.bin': Uint8Array.from([0, 255, 18, 64, 128, 1]),
  }
  return zipSync(parts)
}
function structure(node: Node): unknown {
  if (node.nodeType !== 1) return { type: node.nodeType, value: node.nodeValue }
  const element = node as Element
  return { namespace: element.namespaceURI, name: element.localName,
    attributes: Array.from(element.attributes).filter(attribute => attribute.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
      .map(attribute => [attribute.namespaceURI, attribute.localName, attribute.value]).sort((a, b) => String(a).localeCompare(String(b))),
    children: Array.from(element.childNodes).map(structure) }
}

it('projects only an unaligned standalone direct equation and preserves formula/font/other content and package parts', () => {
  const paragraphProperties = '<w:pPr><w:pStyle w:val="EquationBody"/><w:spacing w:after="160"/><w:rPr><w:rFonts w:ascii="Calibri"/></w:rPr></w:pPr>'
  const untouchedTable = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="autofit"/></w:tblPr><w:tr><w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr><w:p><w:r><w:t>表格保持</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  const source = fixture(`<w:p><w:r><w:t>公式之前</w:t></w:r></w:p><w:p w:rsidR="1234">${paragraphProperties}\n${formula}\n</w:p>${untouchedTable}<w:p><w:r><w:t>公式之后</w:t></w:r></w:p>`,
    '<w:style w:type="paragraph" w:styleId="EquationBody"><w:rPr><w:rFonts w:ascii="Cambria Math"/></w:rPr></w:style>')
  const sourceBefore = source.slice(), beforeParts = unzipSync(source), projected = projectDocxDisplayMath(source), afterParts = unzipSync(projected)
  expect(projected).not.toBe(source); expect(source).toEqual(sourceBefore)
  const before = xml(beforeParts['word/document.xml']), after = xml(afterParts['word/document.xml'])
  const wrappers = Array.from(after.getElementsByTagNameNS(M, 'oMathPara')); expect(wrappers).toHaveLength(1)
  const wrapper = wrappers[0], alignment = wrapper.getElementsByTagNameNS(M, 'jc')
  expect(alignment).toHaveLength(1); expect(alignment[0].getAttributeNS(M, 'val')).toBe('center')
  const equation = wrapper.getElementsByTagNameNS(M, 'oMath')[0]
  expect(structure(equation)).toEqual(structure(before.getElementsByTagNameNS(M, 'oMath')[0]))
  // Remove only the new layout wrapper to prove all other document XML, run
  // fonts and table auto/autofit structure remained semantically identical.
  wrapper.parentNode!.replaceChild(equation, wrapper)
  expect(structure(after.documentElement)).toEqual(structure(before.documentElement))
  expect(Object.keys(afterParts).sort()).toEqual(Object.keys(beforeParts).sort())
  for (const [name, bytes] of Object.entries(beforeParts)) if (name !== 'word/document.xml') expect(afterParts[name], name).toEqual(bytes)
  expect(projectDocxDisplayMath(projected), 'an existing display wrapper needs no second projection').toBe(projected)
})

it('preserves inline text, pictures, breaks, unknown content, multiple or nested equations and existing display math', () => {
  const cases = [
    `<w:p><w:r><w:t>正文</w:t></w:r>${formula}</w:p>`,
    `<w:p>${formula}<w:r><w:drawing/></w:r></w:p>`,
    `<w:p><w:r><w:br/></w:r>${formula}</w:p>`,
    `<w:p><w:r><w:tab/></w:r>${formula}</w:p>`,
    `<w:p><x:unknown/>${formula}</w:p>`,
    `<w:p>${formula}${formula}</w:p>`,
    `<w:p><w:r>${formula}</w:r></w:p>`,
    `<w:p><m:oMathPara><m:oMathParaPr><m:jc m:val="left"/></m:oMathParaPr>${formula}</m:oMathPara></w:p>`,
  ]
  for (const body of cases) { const source = fixture(body); expect(projectDocxDisplayMath(source), body).toBe(source) }
})

it('preserves explicit and inherited paragraph alignment from basedOn, default style and docDefaults', () => {
  const cases = [
    { body: `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${formula}</w:p>`, styles: '' },
    { body: `<w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr>${formula}</w:p>`, styles: '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:jc w:val="right"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>' },
    { body: `<w:p>${formula}</w:p>`, styles: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr><w:jc w:val="both"/></w:pPr></w:style>' },
    { body: `<w:p>${formula}</w:p>`, styles: '<w:docDefaults><w:pPrDefault><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrDefault></w:docDefaults>' },
  ]
  for (const value of cases) { const source = fixture(value.body, value.styles); expect(projectDocxDisplayMath(source)).toBe(source) }
})

it('preserves an explicit document mathematics default justification', () => {
  for (const value of ['left', 'center', 'right', 'centerGroup']) {
    const source = fixture(`<w:p>${formula}</w:p>`, '', `<m:mathPr><m:defJc m:val="${value}"/></m:mathPr>`)
    expect(projectDocxDisplayMath(source), value).toBe(source)
  }
})

it.each([true, false])('converter uses a service-side projection only when standalone math needs it (math=%s)', async math => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'docx-math-projection-')); roots.push(directory)
  const sourcePath = path.join(directory, 'document.docx'), outputDirectory = path.join(directory, 'rendered'), profileDirectory = path.join(directory, 'profile')
  await fs.mkdir(outputDirectory); await fs.mkdir(profileDirectory)
  const source = fixture(math ? `<w:p>${formula}</w:p>` : '<w:p><w:r><w:t>普通正文</w:t></w:r></w:p>')
  await fs.writeFile(sourcePath, source)
  const input = { sourcePath, outputDirectory, profileDirectory }, beforeInput = { ...input }
  const runtime = new WordLayoutRuntime({ directory, candidates: ['fixture-soffice'], run: async () => ({ code: 0, stdout: 'LibreOffice 26.2.4.2\n', stderr: '' }) })
  let conversionCalls = 0
  const run: typeof runPythonProcess = async (_executable, args) => {
    conversionCalls++
    const conversionPath = args.at(-1)!
    expect(conversionPath).toBe(math ? path.join(directory, 'projection', 'document.docx') : sourcePath)
    expect(args).toContain(outputDirectory); expect(args).toContain('pdf:writer_pdf_Export')
    const converted = unzipSync(await fs.readFile(conversionPath)), document = xml(converted['word/document.xml'])
    expect(document.getElementsByTagNameNS(M, 'oMathPara')).toHaveLength(math ? 1 : 0)
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(source)
    return { code: 0, stdout: '', stderr: '' }
  }
  await expect(createWordPreviewConverter(runtime, { run, nativeConverter: null })(input)).resolves.toMatchObject({ engine: { name: 'LibreOffice', version: '26.2.4.2' } })
  expect(conversionCalls).toBe(1); expect(input).toEqual(beforeInput)
  expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(source)
  if (!math) await expect(fs.stat(path.join(directory, 'projection'))).rejects.toMatchObject({ code: 'ENOENT' })
})
