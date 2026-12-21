// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { executeSkillList, executeSkillRead } from '../../src/core/tools/SkillTools'
import { readOrdinarySource } from '../../src/core/tools/ordinarySources'
import { boundedToolResult } from '../../src/core/tools/modelDeliveryBudget'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { readRunMaterial } from '../../src/main/workbench/execution/MaterialReadTools'
import { ManagedBrowserMcpService } from '../../src/main/workbench/externalTools/ManagedBrowserMcpService'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'

const unused = (): never => { throw new Error('Unexpected resource access') }
const ports = { readMaterial: unused, listSkills: unused, readSkill: unused, listMcpResources: unused, readMcpResource: unused }

it('searches an authorized path once and reads the original hit after the disk version changes', async ({ onTestFinished }) => {
  const directory = await mkdtemp(join(tmpdir(), 'source-path-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const service = new AttachmentService({ directory }), ids = new Set<string>()
  const readFile = vi.fn(async (path: string) => ({ name: '日程.txt', path, bytes: Buffer.from('上周南门大堂') }))
  const host: Parameters<typeof readOrdinarySource>[0] = {
    ...ports, readMaterial: (run, name, input) => readRunMaterial(service, ids, run, name, input, readFile),
  }
  const result = await readOrdinarySource(host, 'run', 'file.grep', { source: 'material', path: '日程.txt', query: '南门' })
  if (result.kind !== 'read') throw new Error('Missing text result')
  const { sourceId, hits } = result.data as { sourceId: string; hits: { representationId: string }[] }
  expect(hits).toMatchObject([{ from: 2, to: 4 }])
  readFile.mockImplementationOnce(async path => ({ name: '日程.txt', path, bytes: Buffer.from('改到北门') }))
  const read = { source: 'material', sourceId, representationId: hits[0]!.representationId }
  expect(await readOrdinarySource(host, 'run', 'file.read', read)).toMatchObject({ data: { text: '上周南门大堂' } })
  expect(await readOrdinarySource(host, 'run', 'file.list', { source: 'material', query: '日程' }))
    .toMatchObject({ data: { sources: [{ sourceId, name: '日程.txt' }] } })
  expect(readFile).toHaveBeenCalledTimes(1)
  ids.clear()
  await expect(readOrdinarySource(host, 'run', 'file.read', read)).rejects.toThrow('当前显式输入')
})

it('keeps a long Skill readable by grapheme and version across a transport cut and a cross-page search', async () => {
  const name = 'fixture', path = 'skills/fixture/SKILL.md', content = '🙂'.repeat(63_999) + '接续原文'
  const service = new BundledSkillService({ manifest: { skills: [{ name, path, version: '1', description: '示例', references: [] }] },
    files: { [path]: content } })
  const host: Parameters<typeof readOrdinarySource>[0] = { ...ports,
    listSkills: (run, input, selected) => executeSkillList(service, run, input, selected),
    readSkill: (run, input) => executeSkillRead(service, input, run) }
  const source = { source: 'skill', sourceId: name }
  expect(await readOrdinarySource(host, 'run', 'file.list', { source: 'skill', query: 'fix' }))
    .toMatchObject({ data: { entries: [{ sourceId: name }] } })
  const first = boundedToolResult('file.read', await readOrdinarySource(host, 'run', 'file.read', { ...source, limit: 64_000 }))
  if (first.kind !== 'read') throw new Error('Missing Skill text')
  const part = first.data as { nextOffset: number; content: string; version: string }
  expect(part.nextOffset).toBeLessThan(64_000)
  const rest = await readOrdinarySource(host, 'run', 'file.read', { ...source, offset: part.nextOffset, limit: 64_000, version: part.version })
  if (rest.kind !== 'read') throw new Error('Missing Skill continuation')
  expect(part.content + (rest.data as { content: string }).content).toBe(content)
  expect(await readOrdinarySource(host, 'run', 'file.grep', { ...source, query: '接续' }))
    .toMatchObject({ data: { version: part.version, matches: [{ offset: 63_999 }] } })
  await expect(readOrdinarySource(host, 'run', 'file.read', { ...source, offset: part.nextOffset, version: 'old' }))
    .rejects.toThrow('不能拼接旧页')
})

it('lists only returned MCP resources without starting a browser, discovering tools or executing new commands', async () => {
  const root = await mkdtemp(join(tmpdir(), 'source-mcp-'))
  const bytes = new Uint8Array([137, 80, 78, 71]), mimeType = 'image/png', resourceId = 'image-id'
  const launch = vi.fn()
  const service = new ManagedBrowserMcpService({ scratchRoot: root, embeddedBackend: async () => {
    launch()
    return { discover: unused, control: unused, viewport: unused, stop: async () => {},
      invoke: async input => ({ status: 'returned', service: 'browser', operationId: input.operationId, tool: input.name,
        truncated: false, content: [{ type: 'binary', resourceId, mimeType, byteLength: bytes.length }] }),
      readResource: async id => { expect(id).toBe(resourceId); return { bytes, mimeType } } }
  } })
  const host = { ...ports, listMcpResources: service.listResources.bind(service), readMcpResource: service.readResource.bind(service) }
  try {
    await service.beginRun('run', { permission: 'read-only' })
    const list = () => readOrdinarySource(host, 'run', 'file.list', { source: 'mcp' })
    expect(await list()).toMatchObject({ data: { entries: [] } })
    await expect(readOrdinarySource(host, 'run', 'file.read', { source: 'mcp', sourceId: 'foreign' })).rejects.toThrow('不属于当前任务')
    expect(launch).not.toHaveBeenCalled()
    await service.invoke({ runId: 'run', operationId: 'shot', name: 'browser_take_screenshot', arguments: {} })
    expect(await list()).toMatchObject({ data: { entries: [{ sourceId: resourceId, mimeType }] } })
    expect(await readOrdinarySource(host, 'run', 'file.read', { source: 'mcp', sourceId: 'mcp:' + resourceId }))
      .toMatchObject({ images: [{ resourceId, source: 'mcp', mimeType, byteLength: bytes.length }] })
    await service.stopRun('run')
    await expect(list()).rejects.toThrow('已停止')
  } finally { await service.endRun('run'); await rm(root, { recursive: true, force: true }) }
})

it('resumes MCP text by exact UTF-16 position and searches adjacent terms without losing a surrogate pair', async () => {
  const host = { ...ports, readMcpResource: async () => ({ bytes: Buffer.from('甲🙂甲乙'), mimeType: 'text/plain' }) }
  const source = { source: 'mcp', sourceId: 'download' }
  expect(await readOrdinarySource(host, 'run', 'file.read', { ...source, offset: 1, limit: 1 }))
    .toMatchObject({ data: { text: '🙂', nextOffset: 3 } })
  const scan = { ...source, query: ['甲', '甲乙'], limit: 1 }
  expect(await readOrdinarySource(host, 'run', 'file.grep', scan)).toMatchObject({ data: { nextOffset: 3 } })
  expect(await readOrdinarySource(host, 'run', 'file.grep', { ...scan, offset: 3 }))
    .toMatchObject({ data: { matches: [{ offset: 3, query: '甲' }, { offset: 3, query: '甲乙' }], truncated: false } })
})
