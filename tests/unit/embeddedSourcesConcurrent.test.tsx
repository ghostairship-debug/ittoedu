// @vitest-environment node
import { expect, it } from 'vitest'
import { glxOfficeSession, openReadings, roster } from '../helpers/glxOfficeSession'

it('keeps the current HTML when an earlier workbook read is edited and rejects a late whole-document write', async () => {
  const path = '报名.xlsx', sheet = '原表', entry = 'index.html'
  const html = (title: string, count: number) => '<h1>' + title + '</h1><output id="number">' + count + '</output>'
  const scope = await glxOfficeSession({ [path]: await roster(), [entry]: html('旧稿', 42) }, {
    links: [{ id: 'linked', from: { path, sheet, field: 'B2' }, to: { path: entry, field: 'number' } }],
    publicCells: [{ path, sheet, cells: ['B2'] }],
  })
  const writer = await scope.gateway()
  await writer.call(path)
  const user = scope.snapshot()
  user.files[entry] = html('人工标题', 42)
  await scope.session.commit(user, scope.session.revision)
  const base = scope.session.revision, late = scope.snapshot()
  late.files[entry] = html('过期标题', 42)
  await writer.call(path, { edits: [{ sheet, cell: 'B2', value: 44 }] })
  await expect(scope.session.commit(late, base)).rejects.toThrow('工程已改变')
  const saved = await scope.save()
  expect(saved.files[entry]).toBe(html('人工标题', 44))
  expect((await openReadings(saved)).sheet(sheet).cell('B2')).toBe(44)
  expect((await scope.history('undo')).files[entry]).toBe(html('人工标题', 42))
  expect((await scope.history('undo')).files[entry]).toBe(html('旧稿', 42))
}, 30000)
