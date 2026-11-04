// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import * as worker from '../../src/main/workbench/office/officeContentWorker'
import { officeContentRequestSchema } from '../../src/shared/workbench/officeFiles'

const directories: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const dir of directories.splice(0)) await fs.rm(dir, { recursive: true, force: true }) })
async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'xlsx-transfer-publish-')); directories.push(dir)
  const file = path.join(dir, 'book.xlsx')
  const original = (await applyOfficeContent(undefined, { format: 'xlsx', operation: 'create', sheets: [{ name: 'Data', rows: [[10, 20, 30]] }] })).bytes
  await fs.writeFile(file, original)
  const service = new OfficeFileService(new DocumentHostService(path.join(dir, 'owner')))
  const binding = await service.bindWorking(file, true)
  const observed = await service.inspect(binding, 'xlsx', { actor: 'ai' })
  return { service, binding, observed, file, original }
}
const transfer = (sourceVersion: string) => ({ operation: 'edit' as const, format: 'xlsx' as const, edits: [{ type: 'rangeTransfer' as const, mode: 'cut' as const, sheet: 'Data', range: 'A1', targetSheet: 'Data', targetCell: 'C1', sourceVersion }] })
describe('native range transfer publication authority', () => {
  it('rejects an already stale source instead of copying or clearing observed old cells', async () => {
    const { service, binding, observed, file, original } = await workspace()
    const current = await service.edit(binding, { operation: 'edit', format: 'xlsx', edits: [{ sheet: 'Data', cell: 'A1', value: 99 }] }, { actor: 'human' })
    const history = await service.history(current.binding)
    await expect(service.edit(binding, transfer(binding.fileVersion), { actor: 'ai', observedBytes: observed.observedBytes })).rejects.toThrow('共同草稿发生了变化')
    expect(await service.readWorking(current.binding)).toEqual(current.observedBytes)
    expect(await service.history(current.binding)).toEqual(history)
    expect(await fs.readFile(file)).toEqual(Buffer.from(original))
    await expect(service.edit(current.binding, transfer(binding.fileVersion), { actor: 'human' })).rejects.toThrow('共同草稿发生了变化')
  })
  it('refuses concurrent changes after native preparation without disabling ordinary three-way edits', async () => {
    const { service, binding, observed, file, original } = await workspace()
    let prepared!: () => void, release!: () => void
    const reached = new Promise<void>(resolve => { prepared = resolve }), gate = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(worker, 'applyOfficeContentOffThread').mockImplementation(async (...args) => {
      // Exercise the real package kernel while controlling only the worker boundary;
      // worker startup and formula-engine timing have their separate runtime checks.
      args[2]?.throwIfAborted()
      const result = await applyOfficeContent(args[0], args[1])
      if (args[1].format === 'xlsx' && args[1].operation === 'edit' && args[1].edits.some(edit => 'type' in edit && edit.type === 'rangeTransfer')) { prepared(); await gate }
      return result
    })
    const pending = service.edit(binding, transfer(binding.fileVersion), { actor: 'human' })
    const rejected = expect(pending).rejects.toThrow('共同草稿发生了变化')
    await Promise.race([reached, pending.then(() => { throw new Error('Transfer never reached its publication barrier') })])
    let human: Awaited<ReturnType<typeof service.edit>>, history: Awaited<ReturnType<typeof service.history>>
    try {
      human = await service.edit(binding, { operation: 'edit', format: 'xlsx', edits: [{ sheet: 'Data', cell: 'B1', value: 42 }] }, { actor: 'human' })
      history = await service.history(human.binding)
    } finally { release() }
    await rejected
    expect(await service.readWorking(human.binding)).toEqual(human.observedBytes)
    expect(await service.history(human.binding)).toEqual(history)
    const ordinary = await service.edit(binding, { operation: 'edit', format: 'xlsx', edits: [{ sheet: 'Data', cell: 'C1', value: 77 }] }, { actor: 'ai', observedBytes: observed.observedBytes })
    expect(ordinary.inspection).toMatchObject({ sheets: [{ name: 'Data', cells: [{ cell: 'A1', value: 10 }, { cell: 'B1', value: 42 }, { cell: 'C1', value: 77 }] }] })
    expect(await fs.readFile(file)).toEqual(Buffer.from(original))
  })
  it('requires a transfer to be its own version-bound operation', () => {
    const request = transfer('source')
    expect(() => officeContentRequestSchema.parse({ ...request, edits: [...request.edits, { sheet: 'Data', cell: 'A1', value: 9 }] })).toThrow('必须单独提交')
  })
})
