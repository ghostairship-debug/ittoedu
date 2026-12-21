// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, table } from '../helpers/glxOfficeSession'

it('links one Excel rectangle to Word and PPT in a GLX without shifting blanks or overwriting a local table edit', async () => {
  const sheet = '报名', range = 'B2:D3'
  const rows = [['第一组', '', '未定', ''], ['第二组', '', '', '']]
  const [xlsx, docx, pptx] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: sheet, rows: [
      ['组别', '班级', '限额', '已报名'], ['一', '甲班', null, 18], ['二', '乙班', 40, 23],
    ] }] }),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'table', rows }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '报名核对', table: { rows } }] }),
  ])
  const scope = await glxOfficeSession({ '报名.xlsx': xlsx.bytes, '通知.docx': docx.bytes, '简报.pptx': pptx.bytes })
  const source = { path: '报名.xlsx', sheet, range, mode: 'live' }
  for (const name of ['通知.docx', '简报.pptx']) {
    const target = { ...(await scope.links(name)).tables[0].target, row: 0, column: 1 }
    const peek = (await scope.read(name, { links: { ...source, target } })).links
    if (!peek || !('range' in peek)) throw Error('预览缺失')
    await scope.field(name, { action: 'bindRange', source, target, version: peek.range.version })
    const links = await scope.links(name)
    expect(links.fields).toHaveLength(5)
    expect(links.fields.map(f => f.id).sort()).toEqual(links.relations.map(r => r.to.field).sort())
    expect(links.relations.map(r => r.from.field).sort()).toEqual(['B2', 'B3', 'C3', 'D2', 'D3'])
  }
  const check = async (first: string, second: string) => {
    const project = await scope.save()
    for (const [name, format] of [['通知.docx', 'docx'], ['简报.pptx', 'pptx']] as const)
      expect(table(project.files[name] as Uint8Array, format)[0]).toEqual([
        ['第一组', '甲班', '未定', format === 'docx' ? first : '人工确认'], ['第二组', '乙班', '40', second],
      ])
  }
  const inspection = (await scope.read('简报.pptx')).inspection
  if (inspection?.format !== 'pptx') throw Error('演示文稿缺失')
  const slide = inspection.slides[0], shapeId = slide.shapes.find(s => s.cells)!.shapeId
  await scope.edit('简报.pptx', [{ type: 'tableCell', slide: 0, part: slide.part,
    partVersion: slide.partVersion, shapeId, row: 0, column: 3, text: '人工确认' }])
  await check('18', '23')
  const edit = () => scope.edit('报名.xlsx', [
    { sheet, cell: 'C2', value: 32 }, { sheet, cell: 'D2', value: 21 }, { sheet, cell: 'D3', value: 25 },
  ])
  // A conflicting field blocks the whole batch until the author releases
  // this one cell. Never publish a partially refreshed table.
  const revision = scope.session.revision
  await expect(edit()).rejects.toThrow('已手改')
  expect(scope.session.revision).toBe(revision)
  await check('18', '23')
  const conflict = (await scope.links('简报.pptx')).fields.find(f => f.conflict)!
  expect(conflict.from?.field).toBe('D2')
  await scope.field('简报.pptx', { action: 'unlink', id: conflict.id })
  await edit()
  await check('21', '25')
}, 30000)
