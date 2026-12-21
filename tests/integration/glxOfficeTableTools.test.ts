// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { glxOfficeSession, table } from '../helpers/glxOfficeSession'

it.each(['docx', 'pptx'] as const)('discovers, previews and links a table in an embedded %s through the authorized gateway', async format => {
  const name = '核对单.' + format, rows = [['班级', '第一项', '第二项'], ['甲', '', '手写备注'], ['乙', '', '']]
  const [xlsx, document] = await Promise.all([
    applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [['甲班', null], ['乙班', 23]] }] }),
    applyOfficeContent(undefined, format === 'docx'
      ? { format, operation: 'create', blocks: [{ type: 'table', rows: [['封面']] }, { type: 'table', rows }] }
      : { format, operation: 'create', slides: [{ title: '开场', table: { rows: [['封面']] } }, { title: '报名', table: { rows } }] }),
  ])
  const scope = await glxOfficeSession({ '报名.xlsx': xlsx.bytes, [name]: document.bytes })
  const { call } = await scope.gateway()
  const before = (await call(name, undefined, { links: true })).links!
  expect(before.usage).toContain('bindRange')
  const choices = before.tables
  expect(choices).toHaveLength(2)
  expect(choices[1]).toMatchObject({ rows: 3, columns: 3, ...(format === 'pptx' ? { slide: 1 } : {}) })
  const target = { ...choices[1].target, row: 1, column: 1 }
  const source = { path: '报名.xlsx', sheet: '报名', range: 'A1:B2', mode: 'live' }
  const peek = (await call(name, undefined, { links: { ...source, target } })).links
  if (!peek || !('range' in peek)) throw Error('预览缺失')
  const initial = scope.owner.read()
  const linked = await call(name, { field: { action: 'bindRange', target, source, version: peek.range.version } })
  expect(linked.notices?.join(' ')).toContain('B1')
  expect(scope.owner.read().undoDepth).toBe(initial.undoDepth + 1)
  const tables = () => table(scope.bytes(name), format)
  expect(tables()).toEqual([[['封面']], [rows[0], ['甲', '甲班', '手写备注'], ['乙', '乙班', '23']]])
  const fields = async () => (await call(name, undefined, { links: true })).links!.fields
  expect((await fields()).map(f => f.from)).toEqual(['A1', 'A2', 'B2'].map(field => ({ path: '报名.xlsx', field, sheet: '报名' })))
  await scope.history('undo')
  expect(tables()).toEqual([[['封面']], rows])
  expect(await fields()).toEqual([])
  await scope.history('redo')
  expect(await fields()).toEqual(linked.links!.fields)
  await call('报名.xlsx')
  await call('报名.xlsx', { edits: [{ sheet: '报名', cell: 'B2', value: 26 }] })
  expect(tables()[1][2][2]).toBe('26')
}, 30000)
