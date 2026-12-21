// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { readOrdinarySource } from '../../src/core/tools/ordinarySources'
import { dispatchMaterialTool, readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { r19LessonMaterials } from '../fixtures/r19LessonMaterials'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-material-preparation-')); roots.push(root)
  const batches: { from: number; to: number }[] = []
  const service = new AttachmentService({ directory: root, extractor: { extract: async input => {
    const from = input.pages?.from ?? input.fromPage ?? 1
    const to = Math.min(70, input.pages?.to ?? 70, from + (input.maxPages ?? 70) - 1)
    batches.push({ from, to })
    return { material: { version: 1 as const, extractorVersion: 'fixture-pages', format: 'pdf' as const,
      fragments: Array.from({ length: to - from + 1 }, (_, i) => ({ id: `page-${from + i}`, kind: 'text' as const,
        locator: { part: `page/${from + i}`, page: from + i }, text: from + i === 60 ? 'page 60 target' : `page ${from + i}` })),
      assets: [], gaps: [] }, pageImages: [], totalPages: 70, selectedPages: { from, to } }
  } } })
  const pdf = r19LessonMaterials().find(item => item.format === 'pdf')!
  const source = await service.receiveBytes({ name: pdf.name, bytes: pdf.bytes, source: { kind: 'paste' } })
  const ids = new Set([source.id])
  const unexpected = (): never => { throw new Error('Unexpected access outside material grant') }
  const call = async (name: 'file.read' | 'file.grep' | 'file.list', input: Record<string, unknown>) => {
    const result = await readOrdinarySource({
      readMaterial: (runId, action, raw) => readRunMaterial(service, ids, runId, action, raw, unexpected),
      readMcpResource: unexpected, listMcpResources: unexpected, listSkills: unexpected, readSkill: unexpected,
    }, 'test', name, { source: 'material', ...input })
    if (result.kind !== 'read') throw new Error('Expected material read')
    return result.data as { sourceId: string; nextCursor?: string; sections: { text: string }[] }
  }
  return { service, source, batches, ids, call }
}

it('continues the selected representation through file.read without restating it', async () => {
  const h = await fixture()
  const first = await h.call('file.read', { sourceId: h.source.id, representation: 'text', maxChars: 3 })
  expect(first).toMatchObject({ sections: [{ text: 'pag' }], truncated: true })
  const resume = { sourceId: first.sourceId, cursor: first.nextCursor }
  const second = await h.call('file.read', resume)
  expect(second.sections[0]).toMatchObject({ text: 'e 1', offset: 3 })
  await expect(h.call('file.read', { ...resume, cursor: second.nextCursor, representation: 'auto' })).rejects.toThrow('表示偏好已改变')
  await expect(h.call('file.read', { ...resume, representation: 'image' })).rejects.toThrow('表示偏好已改变')
  const otherId = [...h.ids].find(id => id !== first.sourceId)
  await expect(h.call('file.read', { ...resume, sourceId: otherId })).rejects.toThrow('当前来源或读取范围')
  vi.spyOn(h.service, 'readSnapshot').mockResolvedValueOnce({ ...h.source, digest: '0'.repeat(64) })
  await expect(h.call('file.read', resume)).rejects.toThrow('原件版本')
  h.ids.delete(first.sourceId)
  await expect(h.call('file.read', resume)).rejects.toThrow('当前显式输入')
})

it('keeps the requested page range across extraction batches for both reading and searching', async () => {
  const h = await fixture(), pages = { from: 28, to: 60 }
  const start = { sourceId: h.source.id, pages }
  const first = await h.call('file.read', start)
  const resume = { sourceId: first.sourceId, cursor: first.nextCursor }
  await expect(h.call('file.read', { ...resume, pages: { from: 28, to: 70 } })).rejects.toThrow('读取范围')
  expect(await h.call('file.read', resume)).toMatchObject({ sections: [{ text: 'page 60 target' }], truncated: false,
    unreadPages: [{ from: 1, to: 27 }, { from: 61, to: 70 }] })
  const query = 'target'
  const scan = await h.call('file.grep', { ...start, query })
  expect(await h.call('file.grep', { sourceId: scan.sourceId, query, cursor: scan.nextCursor }))
    .toMatchObject({ hits: [{ location: { page: 60 } }], truncated: false, searchComplete: false })
  expect(h.batches).toEqual([{ from: 28, to: 59 }, { from: 60, to: 60 }])
})

it('lists an explicitly extracted page and retains its read-only identity across overlapping terms', async () => {
  const h = await fixture()
  const page = await h.call('file.list', { sourceId: h.source.id, pages: { from: 60, to: 60 } })
  expect(page).toMatchObject({ derivedFrom: h.source.id, representations: [{ location: { page: 60 } }] })
  const sourceId = page.sourceId
  expect(h.ids.has(sourceId)).toBe(true)
  const query = ['target', 'tar']
  const first = await h.call('file.grep', { sourceId, query, limit: 1, pages: { from: 60, to: 60 } })
  expect(first).toMatchObject({ hits: [{ query: 'target', location: { page: 60 } }], truncated: true })
  const next = await h.call('file.grep', { sourceId, query, cursor: first.nextCursor })
  expect(next).toMatchObject({ hits: [{ query: 'tar', location: { page: 60 } }], truncated: false })
  expect(await h.call('file.read', { sourceId, representationId: 'extracted-1' })).toMatchObject({ text: 'page 60 target' })
})

it('prepares bounded reads directly from the original source and continues past the first batch without moving derived IDs', async () => {
  const h = await fixture()
  const first = await dispatchMaterialTool(h.service, h.ids, 'material.read', { attachmentId: h.source.id, maxChars: 1000 })
  expect(first.data).toMatchObject({ attachmentId: h.source.id, truncated: true, sections: expect.arrayContaining([expect.objectContaining({ location: { part: 'page/1', page: 1 } })]),
    unreadPages: [{ from: 33, to: 70 }] })
  const again = await dispatchMaterialTool(h.service, h.ids, 'material.read', { attachmentId: h.source.id, maxChars: 1000 })
  expect(again.data).toEqual(first.data)
  expect(h.batches).toEqual([{ from: 1, to: 32 }])
  const second = await dispatchMaterialTool(h.service, h.ids, 'material.read', { attachmentId: h.source.id, maxChars: 1000, cursor: (first.data as any).nextCursor })
  expect(second.data).toMatchObject({ truncated: true, coverage: { selectedPages: { from: 33, to: 64 } }, unreadPages: [{ from: 65, to: 70 }] })
  const last = await dispatchMaterialTool(h.service, h.ids, 'material.read', { attachmentId: h.source.id, maxChars: 1000, cursor: (second.data as any).nextCursor })
  expect(last.data).toMatchObject({ truncated: false, coverage: { selectedPages: { from: 65, to: 70 } }, unreadPages: [] })
  expect(h.batches).toEqual([{ from: 1, to: 32 }, { from: 33, to: 64 }, { from: 65, to: 70 }])
})

it('reports unswept pages honestly, locates a later-page match, and reads it with the same original material identity', async () => {
  const h = await fixture()
  const first = await dispatchMaterialTool(h.service, h.ids, 'material.find', { attachmentId: h.source.id, query: 'target' })
  expect(first.data).toMatchObject({ hits: [], searchComplete: false, truncated: true, unreadPages: [{ from: 33, to: 70 }] })
  const second = await dispatchMaterialTool(h.service, h.ids, 'material.find', { attachmentId: h.source.id, query: 'target', cursor: (first.data as any).nextCursor })
  expect(second.data).toMatchObject({ hits: [{ location: { page: 60, part: 'page/60' } }], searchComplete: false, truncated: true })
  const read = await dispatchMaterialTool(h.service, h.ids, 'material.read', { attachmentId: h.source.id, representationId: (second.data as any).hits[0].representationId })
  expect(read.data).toMatchObject({ text: 'page 60 target', location: { page: 60, part: 'page/60' } })
  await expect(dispatchMaterialTool(h.service, new Set(), 'material.read', { attachmentId: h.source.id, representationId: (second.data as any).hits[0].representationId })).rejects.toThrow('当前显式输入')
  const last = await dispatchMaterialTool(h.service, h.ids, 'material.find', { attachmentId: h.source.id, query: 'target', cursor: (second.data as any).nextCursor })
  expect(last.data).toMatchObject({ hits: [], searchComplete: true, truncated: false, unreadPages: [] })
  await expect(dispatchMaterialTool(h.service, h.ids, 'material.find', { attachmentId: h.source.id, query: 'changed', cursor: (second.data as any).nextCursor })).rejects.toThrow('当前来源、版本或查询')
})
