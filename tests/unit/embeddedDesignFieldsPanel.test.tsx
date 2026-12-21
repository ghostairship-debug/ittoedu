// @vitest-environment node
import { expect, it } from 'vitest'
import { applyLinkagePlan, planDesignField, planDesignWorkbookFields, usedOriginalIds,
  type LinkageProjectSnapshot } from '../../src/core/office/linkage'
import { projectEmbeddedWorkbook as run } from '../../src/main/workbench/office/embeddedWorkbookProjection'
import { newDesign, newLayer } from '../../src/renderer/workbench/studio/designBoard'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import { readDesignArchive } from '../../src/shared/workbench/designArchive'
import { roster } from '../helpers/glxOfficeSession'

const decode = (bytes: Uint8Array) => readDesignArchive(new TextDecoder().decode(bytes))
const render = async (bytes: Uint8Array) => decode(bytes).board.layers[0].text
const selection = { type: 'bind', layerId: 'count', start: 3, text: '20', assetId: 'book', sheet: '原表', cell: 'B2' } as const

async function poster() {
  const book = await roster()
  const board = { ...newDesign(), layers: [newLayer('text', { id: 'count', text: '东门 20 人，西门 20 人' }),
    newLayer('text', { id: 'manual', text: '20 人' })] }
  const design = (text = board.layers[0].text, locked = false) => new TextEncoder().encode(JSON.stringify({
    format: 'guoling.design', version: 1, assets: [], board: { ...board, layers: [{ ...board.layers[0], text, locked }, board.layers[1]] },
  }))
  const bytes = design(), version = resourceContentSha256(bytes), workbookVersion = resourceContentSha256(book)
  const model: LinkageProjectSnapshot = {
    assets: { book: { id: 'book', path: '报名.xlsx', workbookVersion },
      file: { id: 'file', path: '入口.design.json', designVersion: version } },
    bytes: { book, file: bytes },
    placements: { first: { id: 'first', designId: 'file' }, second: { id: 'second', designId: 'file' } },
  }
  const bind = (base = model) => planDesignField(base, 'first', selection, version, workbookVersion, run, render)
  return { model, bind, design }
}

it('updates only the picked fragment on both placements and keeps the hidden source reachable', async () => {
  const { model, bind } = await poster()
  const result = applyLinkagePlan(model, await bind())
  const bound = result.snapshot
  expect(usedOriginalIds(bound)).toEqual(new Set(['file', 'book']))
  for (const placement of Object.values(bound.placements)) expect(placement.html).toBe('东门 42 人，西门 20 人')
  expect(decode(bound.bytes.file).board.layers[1].text).toBe('20 人')
  expect(bound.assets.file.officeCells?.count).toMatchObject({ sheet: '原表', cell: 'B2', assetId: 'book' })
  await expect(bind(bound)).rejects.toThrow('设计稿已改变')
  expect(usedOriginalIds(result.undo(bound))).toEqual(new Set(['file']))
})

it.each([true, false])('protects a locked or hand-edited layer and retains the text on detach, locked=%s', async locked => {
  const { model, bind, design } = await poster()
  if (locked) await expect(bind({ ...model, bytes: { ...model.bytes, file: design(undefined, true) } })).rejects.toThrow('解锁')
  const bound = applyLinkagePlan(model, await bind()).snapshot
  const text = locked ? '东门 42 人，西门 20 人' : '东门 41 人，西门 42 人'
  bound.bytes.file = design(text, locked)
  bound.assets.file.designVersion = resourceContentSha256(bound.bytes.file)
  const { snapshot } = await run({ id: 'book', bytes: bound.bytes.book, content: { format: 'xlsx',
    edits: [{ sheet: '原表', cell: 'B2', value: 55 }] } })
  const update = await planDesignWorkbookFields(bound, 'book', snapshot, undefined, render)
  expect(update.notices.join()).toContain(locked ? '已锁定' : '已手改')
  const protectedDraft = applyLinkagePlan(bound, update.edits).snapshot
  const unlink = await planDesignField(protectedDraft, 'first', { type: 'unlink', layerId: 'count' },
    protectedDraft.assets.file.designVersion!, undefined, run, render)
  const detached = applyLinkagePlan(protectedDraft, unlink).snapshot
  expect(await render(detached.bytes.file)).toBe(text)
  expect(usedOriginalIds(detached)).toEqual(new Set(['file']))
})
