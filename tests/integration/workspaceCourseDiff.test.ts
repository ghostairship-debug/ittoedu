// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { compareWorkspaceCourses, compareWorkspaceDesigns } from '../../src/main/workbench/workspaceCourseDiff'
import { workspaceEmbeddedSources } from '../../src/main/workbench/workspaceEmbeddedReferences'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { createPptx } from '../../src/main/workbench/office/pptxContent'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import type { OfficeInternalReference } from '../../src/shared/contracts/component-platform/project'
import { projectEmbeddedFields } from '../../src/main/workbench/office/workspaceFields'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'

function lesson() {
  const project = createBlankCourseProjectV10('春游')
  const root = project.instances[project.rootIds[0]]
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions.text = { id: 'text', role: 'content', title: '文字', implementation: { kind: 'builtin', key: 'guoling.text' } }
  project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', filename: '报名.xlsx', workbookVersion: 'old',
    workspaceLink: { path: '原表/报名.xlsx', mode: 'live', version: 'old' } }
  const workbook = { assetId: 'book', sheet: '报名', range: 'A1:A4' }
  for (const id of ['one', 'two']) project.instances[id] = {
    id, definitionId: WEB_DEFINITION.id, authoring: { workbook }, data: { html: '<table>41</table>' },
  }
  project.instances.trial = { id: 'trial', name: '试算', definitionId: WEB_DEFINITION.id,
    authoring: { workbookProgram: { ...workbook, input: 'A1', read: ['A2'], values: '{"threshold":70}' } },
    data: { html: '<main>报名</main><script>run(1)</script>' } }
  project.instances.note = { id: 'note', name: '标题', definitionId: 'text',
    frame: { width: 100, height: 40, transform: [1,0,0,1,10,20] },
    data: { content: { inlines: [{ type: 'text', text: '周四' }] } } }
  root.childIds = ['one','two','trial','note']
  const archive = () => createCourseProjectV10Archive({ project, resources: {
    assets: { book: new TextEncoder().encode(project.assets.book.workbookVersion) }, components: {},
  } })
  return { project, root, archive }
}

it('shows a shared source once through real Git versions and omits all regenerated worksheet HTML and trial values', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-course-diff-'))
  try {
    const directory = path.join(base, '工作区'), storage = path.join(base, 'versions')
    const filename = '试算.glx', { project, archive } = lesson()
    const files = new WorkspaceFiles()
    await fs.mkdir(directory)
    await fs.writeFile(path.join(directory, filename), archive())
    const { workspaceId, rootEntryId } = await files.registerRoot(directory)
    const entry = (await files.listChildren({ workspaceId, directoryEntryId: rootEntryId })).entries[0]
    if (entry.status !== 'accessible') throw new Error('Missing fixture')
    const scope = { type: 'workspace-versions' as const, workspaceId }
    const version = (name: string) => operateWorkspaceVersions(files, { ...scope,
      request: { action: 'create', name, entryIds: [entry.entryId] } }, storage)
    const before = await version('首稿')
    project.revision++
    project.assets.book.workbookVersion = 'new'
    project.assets.book.workspaceLink = { path: '原表/报名.xlsx', mode: 'pinned', version: 'new', commit: 'b'.repeat(40) }
    for (const id of ['one','two']) project.instances[id].data = { html: '<table>自动重建</table>' }
    project.instances.trial.authoring!.workbookProgram!.values = '{"threshold":65}'
    await fs.writeFile(path.join(directory, filename), archive())
    const after = await version('已固定')
    const diff = await operateWorkspaceVersions(files, { ...scope,
      request: { action: 'course-diff', before: before.commit, after: after.commit, path: filename } }, storage)
    expect(diff.total).toBe(2)
    expect(diff.changes).toMatchObject([
      { object: 'Excel · 报名.xlsx', change: '文件关联', before: '实时关联 · 原表/报名.xlsx', after: '固定版本 · 原表/报名.xlsx · bbbbbbbb' },
      { object: 'Excel · 报名.xlsx', change: '原件版本' },
    ])
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)

it('uses stable object IDs for text, layout and program changes without shifting unrelated siblings', () => {
  const { project, root, archive } = lesson()
  const first = archive()
  project.instances.note.frame!.transform[4] = 35
  project.instances.note.data = { content: { inlines: [{ type: 'text', text: '周五' }] } }
  project.instances.trial.data = { html: '<main>确认报名</main><script>run(1)</script>' }
  delete project.instances.one
  project.instances.three = { ...project.instances.two, id: 'three', name: '另一处表格' }
  root.childIds = ['two','trial','three','note']
  const current = archive()
  const diff = compareWorkspaceCourses(first, current)
  expect(diff.total).toBe(5)
  expect(diff.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ change: '网页文字', before: '报名', after: '确认报名' }),
    expect.objectContaining({ change: '文字', before: '周四', after: '周五' }),
    expect.objectContaining({ change: '移除对象' }), expect.objectContaining({ change: '新增对象' }),
    expect.objectContaining({ change: '位置或尺寸', after: expect.stringContaining('35') }),
  ]))
  project.instances.trial.data = { html: '<main>确认报名</main><script>run(2)</script>' }
  const program = compareWorkspaceCourses(current, archive())
  expect(program.changes).toMatchObject([{ object: '第 1 页 · 试算', change: 'HTML 源码' }])
  expect(JSON.stringify(program)).not.toContain('run(')
})

it('compares embedded Office content once per original, aligning inserted paragraphs and retaining unreadable version notices', async () => {
  const { project, root } = lesson()
  root.childIds!.push('word', 'slide')
  project.instances.word = { id: 'word', definitionId: WEB_DEFINITION.id, data: { html: '<p>旧投影</p>' },
    authoring: { officeView: { assetId: 'notice', format: 'docx' } } }
  project.instances.slide = { id: 'slide', definitionId: WEB_DEFINITION.id, data: { html: '<p>旧投影</p>' },
    authoring: { officeView: { assetId: 'slides', format: 'pptx', slidePart: 'ppt/slides/slide1.xml' } } }
  const pack = async (percent: number, broken = false) => {
    const lines = [...(percent === 70 ? ['各位家长好'] : []), '春游报名', '满 ' + percent + '% 成行', '感谢配合']
    const [book, notice, slides] = await Promise.all([
      createXlsx({ operation: 'create', format: 'xlsx', sheets: [{ name: '报名', rows: [[percent / 100, { formula: 'A1*' + percent }]],
        regions: [{ role: 'input', range: 'A1', numberFormat: '0%' }] }] }),
      createDocx({ operation: 'create', format: 'docx', blocks: lines.map(text => ({ type: 'paragraph', text })) }),
      createPptx({ operation: 'create', format: 'pptx', slides: [{ title: percent === 65 ? '成行' : '暂缓' }] }),
    ])
    project.assets.book.workbookVersion = String(percent)
    project.assets.notice = { id: 'notice', path: 'office/通知.docx', officeVersion: String(percent) }
    project.assets.slides = { id: 'slides', path: 'office/说明.pptx', officeVersion: String(percent) }
    return createCourseProjectV10Archive({ project, resources: {
      assets: { book, notice: broken ? new Uint8Array([1]) : notice, slides }, components: {},
    } })
  }
  const before = await pack(65), after = await pack(70)
  const diff = compareWorkspaceCourses(before, after)
  expect(diff.changes.filter(row => row.change === '原件版本')).toHaveLength(3)
  expect(diff.changes.filter(row => row.change !== '原件版本')).toEqual(expect.arrayContaining([
    { object: 'Excel · 报名.xlsx · 报名!A1', change: '单元格', before: '65%', after: '70%' },
    expect.objectContaining({ object: 'Excel · 报名.xlsx · 报名!B1', change: '公式',
      before: expect.stringContaining('=A1*65'), after: expect.stringContaining('=A1*70') }),
    expect.objectContaining({ object: 'Word · 通知.docx · 第 1 段', change: '新增文字', after: '各位家长好' }),
    { object: 'Word · 通知.docx · 第 2 段 → 第 3 段', change: '文字', before: '满 65% 成行', after: '满 70% 成行' },
    expect.objectContaining({ object: expect.stringContaining('PPT · 说明.pptx · 第 1 页'), change: '文字', before: '成行', after: '暂缓' }),
  ]))
  expect(diff.total).toBe(8)
  const partial = compareWorkspaceCourses(before, await pack(70, true))
  expect(partial.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ object: 'Word · 通知.docx', change: '原件版本', after: expect.stringContaining('无法比较文字') }),
    expect.objectContaining({ object: 'Excel · 报名.xlsx · 报名!A1', after: '70%' }),
    expect.objectContaining({ before: '成行', after: '暂缓' }),
  ]))
})

it('reports a changed cell even when the two sources display the same value and the Word bytes are unchanged', async () => {
  const [word, book] = await Promise.all([
    createDocx({ operation: 'create', format: 'docx', blocks: [{ type: 'paragraph', text: '实际 41' }] }),
    createXlsx({ operation: 'create', format: 'xlsx', sheets: [{ name: '报名', rows: [[41, 41]] }] }),
  ])
  const pkg = new OfficePackage(word)
  const paragraph = projectEmbeddedFields(pkg).paragraphs[0]
  projectEmbeddedFields(pkg, { type: 'bind', id: 'field', paragraphId: paragraph.id, start: 3, text: '41', value: '41' })
  const withMarker = pkg.save()
  const { project, root } = lesson()
  root.childIds!.push('report')
  project.instances.report = { id: 'report', name: '通知', definitionId: WEB_DEFINITION.id,
    authoring: { officeView: { assetId: 'notice', format: 'docx' } }, data: { html: '<p>实际 41</p>' } }
  const archive = (cell?: string) => {
    project.assets.notice = { id: 'notice', filename: '通知.docx', path: 'office/notice.docx', officeVersion: cell ? 'marked' : 'plain',
      ...(cell && { officeCells: { field: { assetId: 'book', sheet: '报名', cell } } }) }
    return createCourseProjectV10Archive({ project, resources: { assets: { book, notice: cell ? withMarker : word }, components: {} } })
  }
  const plain = archive(), first = archive('A1'), second = archive('B1')
  expect(compareWorkspaceCourses(plain, first).changes[0]).toMatchObject({ change: '关联单元格', after: '报名.xlsx · 报名!A1' })
  expect(compareWorkspaceCourses(first, second).changes).toEqual([{
    object: 'Word · 通知.docx · 第 1 段 · 第 4 字起「41」', change: '更换单元格来源',
    before: '报名.xlsx · 报名!A1', after: '报名.xlsx · 报名!B1',
  }])
  expect(compareWorkspaceCourses(second, plain).changes[0]).toMatchObject({ change: '解除单元格关联', after: '未关联' })
})

it('traces a PPT reading to saved Word targets even when the displayed values are identical', async () => {
  const [doc, deck] = await Promise.all([
    createDocx({ operation: 'create', format: 'docx', blocks: [
      { type: 'paragraph', heading: 'title', text: '成行' },
      { type: 'paragraph', text: '成行' },
      { type: 'paragraph', text: '成行' },
    ] }),
    createPptx({ operation: 'create', format: 'pptx', slides: [{ title: '成行' }] }),
  ])
  const word = new OfficePackage(doc), ppt = new OfficePackage(deck)
  const main = word.main(), paraId = '0011ABCD'
  descendants(word.xml(main), NS.word, 'p')[1].setAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', 'w14:paraId', paraId)
  word.write(main)
  const bind = { type: 'bind' as const, start: 0, text: '成行', value: '成行' }
  projectEmbeddedFields(word, { ...bind, id: 'result', paragraphId: 'p2' })
  projectEmbeddedFields(ppt, { ...bind, id: 'decision', paragraphId: projectEmbeddedFields(ppt).paragraphs[0].id })
  const { project, root } = lesson()
  const cell = { assetId: 'book', sheet: '报名', cell: 'I1' }
  project.assets.notice = { id: 'notice', path: 'office/通知.docx', officeVersion: 'v1', officeCells: { result: cell } }
  const assets = { book: Uint8Array.of(1), notice: word.save(), slides: ppt.save() }
  project.instances.slide = { id: 'slide', definitionId: WEB_DEFINITION.id, data: { html: '<p>成行</p>' },
    authoring: { officeView: { assetId: 'slides', format: 'pptx', slidePart: 'ppt/slides/slide1.xml' } } }
  root.childIds!.push('slide')
  const archive = (ref?: OfficeInternalReference) => {
    project.assets.slides = { id: 'slides', path: 'office/说明.pptx', officeVersion: 's1',
      ...(ref && { officeCells: { decision: ref } }) }
    return createCourseProjectV10Archive({ project, resources: { assets, components: {} } })
  }
  const title = archive({ assetId: 'notice', target: { kind: 'title' } })
  const paragraph = archive({ assetId: 'notice', target: { kind: 'paragraph', paraId } })
  const sentence = archive({ assetId: 'notice', target: { kind: 'field', id: 'result' } })
  const sources = workspaceEmbeddedSources(sentence)
  expect(sources.find(item => item.id === 'book')?.readers).toContainEqual(expect.objectContaining({ id: 'notice', fields: ['报名!I1 → 第 3 段'] }))
  expect(sources.find(item => item.id === 'notice')?.readers).toMatchObject([{
    id: 'slides', name: '说明.pptx', fields: [expect.stringContaining('第 3 段 · 内嵌 Excel 字段所在段 → 第 1 页')],
  }])
  expect(compareWorkspaceCourses(archive(), title).changes).toMatchObject([{ change: '引用 Word', after: '通知.docx · 文档主标题' }])
  expect(compareWorkspaceCourses(title, paragraph).changes).toMatchObject([{
    object: expect.stringContaining('PPT · 说明.pptx · 第 1 页'), change: '更换 Word 来源',
    before: '通知.docx · 文档主标题', after: '通知.docx · 第 2 段',
  }])
  expect(compareWorkspaceCourses(paragraph, archive({ assetId: 'notice', target: { kind: 'paragraph', paraId: paraId.toLowerCase() } })).total).toBe(0)
  expect(compareWorkspaceCourses(paragraph, sentence).changes).toMatchObject([{
    change: '更换 Word 来源', before: '通知.docx · 第 2 段', after: '通知.docx · 第 3 段 · 内嵌 Excel 字段所在段',
  }])
  expect(compareWorkspaceCourses(sentence, archive(cell)).changes).toMatchObject([{ change: '更换字段来源', after: '报名.xlsx · 报名!I1' }])
  expect(compareWorkspaceCourses(sentence, archive()).changes).toMatchObject([{ change: '解除 Word 引用', after: '未关联' }])
})

it('compares only stable design layers both on disk and inside a GLX, without leaking the image payload', () => {
  const board = newDesign()
  const red = 'data:image/png;base64,AA==', blue = 'data:image/png;base64,AQ=='
  const image = { ...newLayer('image'), image: 0 }
  const title = newLayer('text', { name: '标题', text: '春游计划' })
  const bg = newLayer('rectangle', { name: '底色', color: '#114488' })
  const data = (layers: unknown[], assets: string[] = [], id = board.id) => new TextEncoder().encode(JSON.stringify({
    format: 'guoling.design', version: 1, assets, board: { ...board, id, layers },
  }))
  const old = data([image, bg, title, newLayer('ellipse')], [red])
  const current = data([{ ...image, image: 1 }, { ...title, text: '春游报名', x: 21 },
    { ...bg, hidden: true, color: '#aa3322' }, newLayer('rectangle')], [blue, red])
  const raw = compareWorkspaceDesigns(old, current)
  expect(raw.changes.map(item => item.change).sort()).toEqual([
    '图层顺序（从下到上）', '图层文字', '位置', '颜色', '显示', '新增图层', '移除图层',
  ].sort())
  const { project, root } = lesson()
  project.instances.poster = { id: 'poster', definitionId: WEB_DEFINITION.id, data: { html: '预览' }, authoring: { designView: { assetId: 'poster' } } }
  root.childIds!.push('poster')
  function packed(poster: Uint8Array, version: string) {
    project.assets.poster = { id: 'poster', path: 'designs/海报.design.json', designVersion: version }
    return createCourseProjectV10Archive({ project, resources: { assets: { book: Uint8Array.of(1), poster }, components: {} } })
  }
  const inside = compareWorkspaceCourses(packed(old, 'before'), packed(current, 'after'))
  expect(inside.changes).toEqual(raw.changes.map(item => ({ ...item, object: item.object.replace('设计画板', '设计画板 · 海报.design.json') })))
  const photo = compareWorkspaceDesigns(data([image], [red]), data([image], [blue]))
  expect(photo.changes).toMatchObject([{ change: '图层图片', before: '原图', after: '已换图' }])
  expect(JSON.stringify(photo)).not.toContain('base64')
  expect(compareWorkspaceDesigns(old, data([{ ...title, text: '其他' }], [], 'different')).changes).toMatchObject([{ change: '更换画板' }])
})
