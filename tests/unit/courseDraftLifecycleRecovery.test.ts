// @vitest-environment node
import { expect, describe, it } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import type { AdvancedDraftRecovery, AuthoringRecoveryRecord } from '../../src/shared/workbench/desktop'
import { projectionRecoveryFixture } from '../helpers/projectionRecoveryFixture'

async function fixture() {
  const h = await projectionRecoveryFixture()
  const { documentId, epoch } = h.snapshot
  const source = (payload: string): AdvancedDraftRecovery => ({
    kind: 'source', documentId, epoch, projectId: documentId, key: 'source', payload,
  })
  const property = { bindingKey: JSON.stringify([documentId, epoch, 'width']), label: '宽度', kind: 'number' as const, raw: '-', composing: false }
  const read = () => h.host.readAuthoringDrafts(documentId)
  return { ...h, documentId, epoch, source, property, read }
}

const claim = ({ id, digest }: AuthoringRecoveryRecord) => ({ id, digest })

describe('durable input adoption', () => {
  it('retains distinct raw alternatives at one target across reopen without replaying any of them', async () => {
    const h = await fixture()
    await h.host.writeAuthoringDrafts(h.documentId, { advanced: [h.source('不同输入 A'), h.source('不同输入 B')] })
    const cold = new DocumentHostService(h.journal), reopened = await cold.open(h.filename)
    const drafts = await cold.readAuthoringDrafts(reopened.documentId)
    expect(drafts?.advanced.map(value => value.payload)).toEqual(['不同输入 A', '不同输入 B'])
    expect(reopened).toMatchObject({ model: h.snapshot.model, dirty: false, undoDepth: 0 })
    expect(reopened.epoch).not.toBe(h.epoch)
    await cold.clearAuthoringDrafts(reopened.documentId)
    expect((await cold.readAuthoringDrafts(reopened.documentId))?.advanced).toHaveLength(2)
    const [first] = drafts!.recoveryRecords!
    await cold.claimAuthoringDrafts(reopened.documentId, reopened.epoch, [claim(first!)])
    await cold.clearAuthoringDrafts(reopened.documentId)
    expect((await cold.readAuthoringDrafts(reopened.documentId))?.advanced.map(value => value.payload)).toEqual(['不同输入 B'])
  })

  it('rejects stale claims and writes, then permits a retry against the actual destination epoch', async () => {
    const h = await fixture()
    await h.host.writeAuthoringDrafts(h.documentId, { advanced: [h.source('原稿')] })
    const original = claim((await h.read())!.recoveryRecords![0]!)
    const cold = new DocumentHostService(h.journal), reopened = await cold.open(h.filename)
    const id = reopened.documentId
    await expect(cold.claimAuthoringDrafts(id, h.epoch, [original])).rejects.toThrow('已关闭或重开')
    await expect(cold.writeAuthoringDrafts(id, { advanced: [] }, h.epoch)).rejects.toThrow('已关闭或重开')
    await expect(cold.claimAuthoringDrafts(id, reopened.epoch, [original, { ...original, digest: '已失效' }])).rejects.toThrow('未消费恢复记录')
    await cold.clearAuthoringDrafts(id)
    expect((await cold.readAuthoringDrafts(id))?.advanced[0]?.payload).toBe('原稿')
    await cold.claimAuthoringDrafts(id, reopened.epoch, [original])
    const newer = { ...h.source('新输入'), epoch: reopened.epoch, documentId: id, projectId: id }
    await cold.writeAuthoringDrafts(id, { advanced: [newer] }, reopened.epoch)
    expect((await cold.readAuthoringDrafts(id))?.advanced).toEqual([newer])
    await cold.clearAuthoringDrafts(id)
    expect(await cold.readAuthoringDrafts(id)).toBeNull()
  })

  it('retains a rejected raw input while replacing adopted input and clearing only the matching owner slice', async () => {
    const h = await fixture()
    await h.host.writeAuthoringDrafts(h.documentId, { advanced: [h.source('无法采用'), h.source('已采用')], properties: [h.property] })
    const retained = claim((await h.read())!.recoveryRecords![0]!)
    await h.host.writeAuthoringDrafts(h.documentId, { retainedRecords: [retained], advanced: [h.source('继续编辑')] })
    expect((await h.read())?.advanced.map(value => value.payload)).toEqual(['无法采用', '继续编辑'])
    await h.host.writeAuthoringDrafts(h.documentId, { advanced: [] })
    expect(await h.read()).toMatchObject({ advanced: [h.source('无法采用')], properties: [h.property] })
    await h.host.clearAuthoringDrafts(h.documentId)
    expect(await h.read()).toMatchObject({ advanced: [h.source('无法采用')], properties: [] })
  })

  it('rejects foreign targets without erasing prior input and orders a pending write before its subsequent clear', async () => {
    const h = await fixture()
    await h.host.writeAuthoringDrafts(h.documentId, { advanced: [h.source('原稿')] })
    await expect(h.host.writeAuthoringDrafts(h.documentId, { advanced: [{ ...h.source('异文档'), documentId: 'other' }] })).rejects.toThrow('未覆盖')
    await expect(h.host.writeAuthoringDrafts(h.documentId, { properties: [{ ...h.property, bindingKey: '["other"]' }] })).rejects.toThrow('未覆盖')
    expect((await h.read())?.advanced).toEqual([h.source('原稿')])
    const pending = h.host.writeAuthoringDrafts(h.documentId, { advanced: [h.source('后续草稿')] })
    const clear = h.host.writeAuthoringDrafts(h.documentId, { advanced: [] })
    await Promise.all([pending, clear])
    expect(await h.read()).toBeNull()
  })
})
