// @vitest-environment node
import { expect, it } from 'vitest'
import { join } from 'node:path'
import { readFile, rename } from 'node:fs/promises'
import { glxOfficeSession, roster } from '../helpers/glxOfficeSession'
import { changeLink, linkedWorkbook, reading } from '../helpers/workbookLinkage'
import { readGlxWorkbook, savedWorkspaceProject, workspaceEmbeddedWorkbooks } from '../../src/main/workbench/workspaceEmbeddedReferences'

it('selects a hidden workbook by project and path, preserves row identity across a move, and freezes the chosen version', async () => {
  const left = '甲/名单.xlsx', right = '乙/名单.xlsx', sheet = '原表', path = '原件.glx'
  const bytes = await roster()
  const host = await glxOfficeSession({ [left]: bytes, [right]: bytes }, {
    links: [], publicCells: [left, right].map(path => ({ path, sheet, cells: ['B2'] })),
  })
  await host.save(path)
  const saved = await readFile(join(host.root, path))
  const revision = await savedWorkspaceProject(saved)
  const [first, second] = workspaceEmbeddedWorkbooks(revision)
  expect(first.name).toBe(second.name)
  expect(first.assetId).not.toBe(second.assetId)
  expect(() => readGlxWorkbook(revision, { ...first, projectId: 'other' })).toThrow('来源工程已变化')
  expect(() => readGlxWorkbook(revision, { ...first, assetId: first.name })).toThrow('移除')
  const { model, assetId } = await linkedWorkbook(bytes, { sheet }, ['B2'], 'A2:B2')
  const linked = await changeLink(model, { action: 'link', path, mode: 'live', embedded: first, ...readGlxWorkbook(revision, first) })
  await host.edit(first.assetId, [{ type: 'insertRows', sheet, index: 2, count: 1 },
    { sheet, cell: 'B2', value: 999 }, { sheet, cell: 'B3', value: 48 }])
  await host.edit(second.assetId, [{ sheet, cell: 'B2', value: 30 }])
  await host.save(path)
  const movedTo = '迁移.glx'
  await rename(join(host.root, path), join(host.root, movedTo))
  const current = await savedWorkspaceProject(join(host.root, movedTo))
  const moved = await changeLink(linked, { action: 'relocate', from: path, to: movedTo })
  expect(moved.assets[assetId].workspaceLink).toMatchObject({ path: movedTo, embedded: first })
  await expect(changeLink(moved, { action: 'relocate', from: path, to: movedTo })).rejects.toThrow('当前来源已改变')
  const refreshed = await changeLink(moved, { action: 'refresh', ...readGlxWorkbook(current, first) })
  expect(refreshed.placements.grid.workbook?.range).toBe('A3:B3')
  expect(JSON.parse(reading(refreshed).values).cells.B2).toBe(48)
  const pin = await changeLink(linked, { action: 'link', path, mode: 'pinned', commit: 'history-1', embedded: second,
    ...readGlxWorkbook(revision, second) })
  expect(pin.assets[assetId].workspaceLink).toMatchObject({ embedded: second, commit: 'history-1' })
  expect(JSON.parse(reading(pin).values).cells.B2).toBe(42)
  await expect(changeLink(pin, { action: 'refresh', ...readGlxWorkbook(current, second) })).rejects.toThrow('固定')
  const plain = await changeLink(pin, { action: 'link', path: '独立.xlsx', mode: 'manual', bytes: readGlxWorkbook(current, second).bytes })
  expect(plain.assets[assetId].workspaceLink?.embedded).toBeUndefined()
  expect(JSON.parse(reading(plain).values).cells.B2).toBe(30)
}, 30000)
