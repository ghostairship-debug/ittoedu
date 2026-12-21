// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData, projectDataToGlxModel } from '../../src/core/v2/glxDocumentModel'
import { compareWorkspaceCourses, compareWorkspaceDesigns } from '../../src/main/workbench/workspaceCourseDiff'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'

function fixture() {
  const model = createGlxModel({ title: '春游' })
  const project = modelToProjectData(model)
  const archive = () => createGlxBytes(projectDataToGlxModel(project, model))
  const place = (id: string, path: string) => project.canvas.blocks.push({
    id, pageId: 'start', shared: true, path, frame: { x: 0, y: 0, w: 360, h: 200, z: project.canvas.blocks.length },
  })
  return { project, archive, place }
}

it('compares stable page and block identities without exposing script source or counting a shared HTML original twice', async () => {
  const { project, archive, place } = fixture()
  project.files['卡片.html'] = '<h2>报名人数</h2>'
  place('first', '卡片.html')
  place('second', '卡片.html')
  const original = await archive()
  expect((await compareWorkspaceCourses(original, await archive())).total).toBe(0)
  project.deck.pages[0].width = 1536
  project.canvas.blocks[0].frame.x = 100
  project.files['卡片.html'] = '<h2>参加人数</h2>'
  const changed = await archive()
  const diff = await compareWorkspaceCourses(original, changed)
  expect(diff.changes.map(item => item.change)).toEqual(['画布尺寸', '位置或尺寸', '网页文字'])
  expect(diff.changes[2]).toMatchObject({ before: '报名人数', after: '参加人数' })
  project.files['卡片.html'] = '<script>const privateSource = 1</script>'
  const program = await compareWorkspaceCourses(changed, await archive())
  expect(program.changes[0].change).toBe('HTML 源码')
  expect(JSON.stringify(program)).not.toContain('privateSource')
})

it('compares actual workbook cells and inserted Office paragraphs once per original and preserves an unreadable-original notice', async () => {
  const { project, archive, place } = fixture()
  const workbook = async (n: number) => (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx',
    sheets: [{ name: '报名', rows: [[n]] }] })).bytes
  const document = async (...lines: string[]) => (await applyOfficeContent(undefined, { operation: 'create', format: 'docx',
    blocks: lines.map(text => ({ type: 'paragraph', text })) })).bytes
  project.files['报名.xlsx'] = await workbook(71)
  project.files['通知.docx'] = await document('文稿标题', '报名说明')
  place('first', '报名.xlsx')
  place('second', '报名.xlsx')
  place('body', '通知.docx')
  const before = await archive()
  project.files['报名.xlsx'] = await workbook(72)
  project.files['通知.docx'] = await document('文稿标题', '新增通知', '报名说明')
  const after = await archive()
  const { changes } = await compareWorkspaceCourses(before, after)
  expect(changes.map(item => item.change).sort()).toEqual(['单元格', '新增文字'].sort())
  expect(changes.find(item => item.change === '单元格')).toMatchObject({ before: '71', after: '72' })
  project.files['通知.docx'] = Uint8Array.of(0)
  expect((await compareWorkspaceCourses(after, await archive())).changes[0].after).toContain('无法读取详细内容')
})

it('reports a changed binding even if same-name workbook bytes and the displayed value are identical', async () => {
  const { project, archive } = fixture()
  const bytes = (await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [{ name: '数据', rows: [[19]] }] })).bytes
  project.files['甲/报名.xlsx'] = bytes
  project.files['乙/报名.xlsx'] = bytes
  const from = { path: '甲/报名.xlsx', field: 'A1', sheet: '数据' }
  project.bindings.links = [{ id: '人数', from, to: { path: 'index.html', field: '人数' } }]
  const first = await archive()
  from.path = '乙/报名.xlsx'
  expect((await compareWorkspaceCourses(first, await archive())).changes).toEqual([{
    object: 'index.html · 人数', change: '更换字段来源', before: '甲/报名.xlsx · 数据!A1', after: '乙/报名.xlsx · 数据!A1',
  }])
})

it('compares only stable design layers both on disk and inside a GLX, without leaking the image payload', async () => {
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
  const { project, archive } = fixture()
  project.files['海报.design.json'] = old
  const first = await archive()
  project.files['海报.design.json'] = current
  const inside = await compareWorkspaceCourses(first, await archive())
  expect(inside.changes.map(item => item.change)).toEqual(raw.changes.map(item => item.change))
  const photo = compareWorkspaceDesigns(data([image], [red]), data([image], [blue]))
  expect(photo.changes).toMatchObject([{ change: '图层图片', before: '原图', after: '已换图' }])
  expect(JSON.stringify(photo)).not.toContain('base64')
  expect(compareWorkspaceDesigns(old, data([{ ...title, text: '其他' }], [], 'different')).changes).toMatchObject([{ change: '更换画板' }])
})
