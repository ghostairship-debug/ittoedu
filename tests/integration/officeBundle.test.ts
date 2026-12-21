// @vitest-environment node
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { projectEmbeddedOffice } from '../../src/main/workbench/office/embeddedOfficeProjection'
import { projectEmbeddedWorkbook } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { prepareOfficeBundle } from '../../src/renderer/composition/officeBundle'
import type { ComponentAsset } from '../../src/shared/contracts/component-platform/project'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { embeddedOfficeRequestSchema, type EmbeddedOfficeRequest } from '../../src/shared/workbench/embeddedOffice'
import { wordSources } from '../../src/shared/workbench/wordSources'

beforeEach(() => {
  vi.stubGlobal('window', { desktopAPI: {
    embeddedOffice: (input: EmbeddedOfficeRequest) => projectEmbeddedOffice(embeddedOfficeRequestSchema.parse(input)),
    embeddedWorkbook: projectEmbeddedWorkbook,
  } })
})
afterEach(() => { vi.unstubAllGlobals() })

function project() {
  const target = { project: createBlankCourseProjectV10('春游'), resources: { assets: {} as Record<string, Uint8Array>, components: {} } }
  function add(id: string, filename: string, bytes: Uint8Array, officeCells?: ComponentAsset['officeCells']) {
    const version = resourceContentSha256(bytes), extension = filename.split('.').at(-1)!
    target.project.assets[id] = { id, filename, path: 'office/' + id + '.' + extension,
      ...(/xlsx/i.test(extension) ? { workbookVersion: version } : { officeVersion: version, officeCells }) }
    target.resources.assets[id] = bytes
  }
  return { target, add }
}

async function mark(bytes: Uint8Array, id: string, text: string) {
  const { format, paragraphs } = inspectOfficeFields(bytes)
  const paragraph = paragraphs.find(p => p.text.includes(text))!
  const snapshot = await projectEmbeddedOffice({ id, format, bytes, fieldEdit: { type: 'bind', id,
    paragraphId: paragraph.id, start: paragraph.text.indexOf(text), text, value: text } })
  return snapshot.bytes
}

it('delivers a single selected deck with its Word and Excel sources, including same-named independent workbooks', async () => {
  const { target, add } = project()
  const [book, another, word, ppt] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[18,23,{ formula:'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[12]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '已有 41 人报名。' },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx',
      slides: [{ title: '春游通知', body: ['已有 41 人报名。', '另有 12 位家长。'] }] }),
  ])
  // An external editor kept the previous result. GLX reads the formula, but
  // the receiver of the standalone workbook may use just the saved cache.
  const parts = unzipSync(book.bytes), sheet = 'xl/worksheets/sheet1.xml'
  const stale = strFromU8(parts[sheet]!).replace('<v>41</v>', '<v>39</v>')
  expect(stale).toContain('<v>39</v>')
  parts[sheet] = strToU8(stale)
  const input = zipSync(parts)
  add('book', '甲/报名.xlsx', input)
  add('other', '乙/报名.xlsx', another.bytes)
  add('private', '私有原表.xlsx', another.bytes)
  add('doc', '通知.docx', await mark(word.bytes, 'cell', '41'), { cell: { assetId: 'book', sheet: '统计', cell: 'C1' } })
  let deck = await mark(ppt.bytes, 'title', '春游通知')
  deck = await mark(deck, 'paragraph', '已有 41 人报名。')
  deck = await mark(deck, 'count', '12')
  add('slides', '说明.pptx', deck, {
    title: { assetId: 'doc', target: { kind: 'title' } },
    paragraph: { assetId: 'doc', target: { kind: 'field', id: 'cell' } },
    count: { assetId: 'other', sheet: '统计', cell: 'A1' },
  })
  const bundle = await prepareOfficeBundle(target, ['slides','slides'])
  expect(bundle.suggestedName).toMatch(/春游.*\.zip$/)
  expect(bundle.warnings).toEqual([])
  expect(bundle.files.map(f => [f.id, f.linked])).toEqual([['book',0],['doc',1],['other',0],['slides',3]])
  const files = unzipSync(bundle.bytes)
  expect(Object.keys(files).sort()).toEqual(['报名.xlsx','报名（2）.xlsx','通知.docx','说明.pptx'].sort())
  expect(strFromU8(unzipSync(files['报名.xlsx']!)[sheet]!)).toContain('<v>41</v>')
  expect(strFromU8(unzipSync(target.resources.assets.book!)[sheet]!)).toBe(stale)
  expect(bundle.officeCopies.find(copy => copy.id === 'book')?.bytes).toEqual(files['报名.xlsx'])
  const delivered = files['通知.docx']
  const links = inspectOfficeFields(files['说明.pptx']).fields
  expect(inspectOfficeFields(delivered).fields).toMatchObject([{ id: 'cell',
    source: { path: '报名.xlsx', mode: 'live', sheet: '统计', cell: 'C1' }, adoptedVersion: resourceContentSha256(files['报名.xlsx']) }])
  expect(links.find(f => f.id === 'count')).toMatchObject({ source: { path: '报名（2）.xlsx', cell: 'A1' },
    adoptedVersion: resourceContentSha256(files['报名（2）.xlsx']) })
  expect(links.find(f => f.id === 'paragraph')).toMatchObject({ source: { path: '通知.docx', target: { kind:'field', id:'cell' } },
    adoptedVersion: resourceContentSha256(delivered) })
  const changed = applyOfficeFields(delivered, { type: 'refresh', values: { cell:'45' } })
  const reread = await projectEmbeddedOffice({ id: 'doc', format: 'docx', bytes: changed.bytes })
  if (reread.inspection.format !== 'docx') throw Error('expected DOCX')
  const reading = wordSources(reread.inspection, changed.inspection.fields).value({ kind: 'field', id: 'cell' })
  expect(reading).toBe('已有 45 人报名。')
  const refreshed = applyOfficeFields(files['说明.pptx'], { type: 'refresh', values: { paragraph:reading } })
  expect(refreshed.inspection.fields.find(f => f.id === 'paragraph')?.value).toBe(reading)
  expect(inspectOfficeFields(target.resources.assets.doc).fields).toEqual([])
})

it('retains current wording but drops stale, missing, hand-edited and old workspace links and their unused originals', async () => {
  const { target, add } = project()
  const [book, word] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[18]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', text: '合计 17 人' }, { type: 'paragraph', text: '缺失 12 人' },
      { type: 'paragraph', text: '旧稿 22 人' }, { type: 'paragraph', text: '家长 18 人' },
    ] }),
  ])
  let doc = await mark(word.bytes, 'stale', '17')
  doc = await mark(doc, 'missing', '12')
  doc = await mark(doc, 'conflict', '18')
  const para = inspectOfficeFields(doc).paragraphs.find(p => p.text.includes('22'))!
  doc = applyOfficeFields(doc, { type: 'bind', paragraphId: para.id, start: para.text.indexOf('22'), text:'22', value:'22',
    source: { path:'旧稿/报名.xlsx', mode:'live', sheet:'统计', cell:'A1' } }).bytes
  doc = (await applyOfficeContent(doc, { operation: 'edit', format: 'docx',
    edits: [{ type: 'paragraph', index: 3, text: '家长 20 人' }] })).bytes
  add('book', '报名.xlsx', book.bytes)
  const source = { assetId:'book', sheet:'统计', cell:'A1' }
  add('doc', '通知.docx', doc, { stale:source, missing:{ ...source, assetId:'missing' }, conflict:source })
  const bundle = await prepareOfficeBundle(target, ['doc'])
  expect(bundle.files).toEqual([{ id:'doc', name:'通知.docx', format:'docx', linked:0 }])
  expect(bundle.warnings.join(' ')).toMatch(/不一致.*缺少.*外部关联.*手动修改/)
  const files = unzipSync(bundle.bytes)
  expect(Object.keys(files)).toEqual(['通知.docx'])
  const output = await projectEmbeddedOffice({ id:'doc', format:'docx', bytes:files['通知.docx'] })
  expect(output.fieldInfo?.fields).toEqual([])
  expect(output.fieldInfo?.paragraphs.map(p => p.text)).toEqual(['合计 17 人','缺失 12 人','旧稿 22 人','家长 20 人'])
  expect(inspectOfficeFields(target.resources.assets.doc).fields[0].source.path).toBe('旧稿/报名.xlsx')
})

it('keeps a temporarily empty Excel cell in the linked copy without adopting stale text', async () => {
  const { target, add } = project()
  const book = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '报名', rows: [['班级', '人数'], ['乙']] }] })
  add('book', '报名.xlsx', book.bytes)
  for (const text of ['待填', '31']) {
    const word = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', text: '人数 ' + text }] })
    add('notice', '通知.docx', await mark(word.bytes, 'count', text), { count: { assetId: 'book', sheet: '报名', cell: 'B2' } })
    const bundle = await prepareOfficeBundle(target, ['notice'])
    expect(bundle.files.map(file => file.id)).toEqual(text === '待填' ? ['book', 'notice'] : ['notice'])
    expect(bundle.warnings.length).toBe(text === '待填' ? 0 : 1)
  }
})
