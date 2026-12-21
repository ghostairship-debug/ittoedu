// @vitest-environment node
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { portableOfficeCopy } from '../../src/main/workbench/portableOfficeCopy'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { OfficeFieldSource } from '../../src/shared/workbench/officeFields'
import { glxOfficeSession, projectModel } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: {} }))

function sources(data: Record<string, Uint8Array>) {
  return async (path: string) => {
    const bytes = data[path]
    if (!bytes) throw Object.assign(new Error(path), { code: 'ENOENT' })
    return { path, name: path.split('/').at(-1)!, bytes, version: resourceContentSha256(bytes) }
  }
}

function mark(bytes: Uint8Array, text: string, source: OfficeFieldSource) {
  const paragraph = inspectOfficeFields(bytes).paragraphs.find(p => p.text.includes(text))!
  return applyOfficeFields(bytes, { type: 'bind', source, paragraphId: paragraph.id,
    start: paragraph.text.indexOf(text), text, value: text }).bytes
}

it('packages a deck with its Word source and two independent workbooks, then updates the offline chain', async () => {
  const [book, another, word, ppt] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[18,23,{ formula:'SUM(A1:B1)' }]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[12]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', heading: 'title', text: '春游通知' }, { type: 'paragraph', text: '已有 41 人报名。' },
    ] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'pptx',
      slides: [{ title: '春游通知', body: ['已有 41 人报名。', '另有 12 位家长。'] }] }),
  ])
  // Use the calculated value without overwriting the original stale cache.
  const parts = unzipSync(book.bytes), sheet = 'xl/worksheets/sheet1.xml'
  const stale = strFromU8(parts[sheet]!).replace('<v>41</v>', '<v>39</v>')
  expect(stale).toContain('<v>39</v>')
  parts[sheet] = strToU8(stale)
  const input = zipSync(parts)
  const doc = mark(word.bytes, '41', { path: '甲/报名.xlsx', sheet: '统计', cell: 'C1', mode: 'live' })
  const id = inspectOfficeFields(doc).fields[0].id
  let deck = mark(ppt.bytes, '春游通知', { kind: 'docx', path: '通知.docx', mode: 'live', target: { kind: 'title' } })
  deck = mark(deck, '已有 41 人报名。', { kind: 'docx', path: '通知.docx', mode: 'live', target: { kind: 'field', id } })
  deck = mark(deck, '12', { path: '乙/报名.xlsx', sheet: '统计', cell: 'A1', mode: 'live' })
  const read = sources({ '甲/报名.xlsx': input, '乙/报名.xlsx': another.bytes, '私有原表.xlsx': another.bytes, '通知.docx': doc })
  const model = projectModel({ '通知.docx': doc, '说明.pptx': deck })
  const { summary } = await portableOfficeCopy(model, read)
  expect(summary.skipped).toEqual([])
  expect(summary.groups.find(g => g.source === '通知.docx')).toMatchObject({ kind: 'embedded', consumers: [{ document: '说明.pptx', count: 2 }] })
  const ids = summary.groups.map(g => g.id)
  const copy = await portableOfficeCopy(model, read, [...ids, ids[0]])
  expect(copy.converted).toBe(4)
  const project = modelToProjectData(copy.model)
  const { links } = project.bindings
  const first = links.find(l => l.to.path === '通知.docx')!.from.path
  const second = links.find(l => l.from.field === 'A1')!.from.path
  expect(first).not.toBe(second)
  for (const path of [first, second]) expect(path.split('/').at(-1)).toBe('报名.xlsx')
  expect(Object.keys(project.files).filter(p => /\.(docx|xlsx|pptx)$/.test(p)).sort()).toEqual([first, second, '通知.docx', '说明.pptx'].sort())
  expect(links).toContainEqual(expect.objectContaining({ from: expect.objectContaining({ path: '通知.docx', field: id }),
    to: expect.objectContaining({ path: '说明.pptx' }) }))
  expect(inspectOfficeFields(project.files['通知.docx'] as Uint8Array).fields).toEqual([])
  const h = await glxOfficeSession(project.files, project.bindings)
  await h.edit(first, [{ sheet: '统计', cell: 'A1', value: 22 }])
  await h.edit(second, [{ sheet: '统计', cell: 'A1', value: 13 }])
  const saved = await h.save()
  const paragraphs = (path: string) => inspectOfficeFields(saved.files[path] as Uint8Array).paragraphs.map(p => p.text)
  expect(paragraphs('通知.docx')).toContain('已有 45 人报名。')
  expect(paragraphs('说明.pptx')).toEqual(expect.arrayContaining(['春游通知', '已有 45 人报名。', '另有 13 位家长。']))
  expect(strFromU8(unzipSync(input)[sheet])).toBe(stale)
  expect(inspectOfficeFields(doc).fields[0]).toMatchObject({ value: '41', source: { path: '甲/报名.xlsx' } })
  expect(modelToProjectData(model).bindings.links).toEqual([])
}, 30000)

it('retains current wording and reports stale, missing, hand-edited and pinned links without embedding their originals', async () => {
  const [book, word] = await Promise.all([
    applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '统计', rows: [[18]] }] }),
    applyOfficeContent(undefined, { operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', text: '合计 17 人' }, { type: 'paragraph', text: '缺失 12 人' },
      { type: 'paragraph', text: '旧稿 22 人' }, { type: 'paragraph', text: '家长 18 人' },
    ] }),
  ])
  const source = { path: '报名.xlsx', sheet: '统计', cell: 'A1', mode: 'live' } as const
  let doc = mark(word.bytes, '17', source)
  doc = mark(doc, '12', { ...source, path: '缺失.xlsx' })
  doc = mark(doc, '18', source)
  doc = mark(doc, '22', { ...source, path: '旧稿/报名.xlsx', mode: 'pinned', commit: 'a'.repeat(40) })
  doc = (await applyOfficeContent(doc, { operation: 'edit', format: 'docx',
    edits: [{ type: 'paragraph', index: 3, text: '家长 20 人' }] })).bytes
  const result = await portableOfficeCopy(projectModel({ '通知.docx': doc }), sources({ '报名.xlsx': book.bytes }))
  expect(result.summary.groups).toEqual([])
  expect(result.summary.skipped.map(s => s.reason)).toEqual(expect.arrayContaining([
    expect.stringContaining('与当前文字不同'), expect.stringContaining('找不到来源'), expect.stringContaining('已手动改写'), expect.stringContaining('固定版本'),
  ]))
  const files = modelToProjectData(result.model).files
  expect(Object.keys(files).some(name => name.endsWith('.xlsx'))).toBe(false)
  expect(inspectOfficeFields(files['通知.docx'] as Uint8Array).paragraphs.map(p => p.text))
    .toEqual(['合计 17 人', '缺失 12 人', '旧稿 22 人', '家长 20 人'])
})

it('keeps a temporarily empty Excel cell in the linked copy without adopting stale text', async () => {
  const book = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '报名', rows: [['班级', '人数'], ['乙']] }] })
  for (const text of ['待填', '31']) {
    const word = await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
      blocks: [{ type: 'paragraph', text: '人数 ' + text }] })
    const doc = mark(word.bytes, text, { path: '报名.xlsx', sheet: '报名', cell: 'B2', mode: 'live' })
    const model = projectModel({ '通知.docx': doc })
    const read = sources({ '报名.xlsx': book.bytes })
    const { summary } = await portableOfficeCopy(model, read)
    expect(summary.skipped.length).toBe(text === '待填' ? 0 : 1)
    const copy = await portableOfficeCopy(model, read, summary.groups.map(g => g.id))
    expect(modelToProjectData(copy.model).bindings.links).toHaveLength(text === '待填' ? 1 : 0)
  }
})
