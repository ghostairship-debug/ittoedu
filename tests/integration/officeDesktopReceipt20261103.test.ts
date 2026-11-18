// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { OfficeFileService } from '../../src/main/workbench/office/OfficeFileService'
import { OfficeDraftUpdatedError } from '../../src/main/workbench/office/OfficeDrafts'
import * as officeWorker from '../../src/main/workbench/office/officeContentWorker'
import { applyOfficeContent, inspectOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { readPptxPreview } from '../../src/main/workbench/officePreviewDesktopService'
import { operateOfficeDocument } from '../../src/main/workbench/officeDocumentDesktopService'
import type { OfficeContentRequest } from '../../src/shared/workbench/officeFiles'
const runtime = vi.hoisted(() => ({ host: null as unknown as DocumentHostService, authorize: vi.fn(async (filename: string) => filename) }))
vi.mock('electron', () => ({ app: { getPath: () => '', getAppPath: () => '', isPackaged: false }, net: {} }))
vi.mock('../../src/main/workbench/documentHost', () => ({ documentHost: () => runtime.host }))
vi.mock('../../src/main/workbench/workspaceFilesDesktopService', () => ({ assertAuthorizedWorkspacePath: runtime.authorize }))
const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await fs.rm(root,{recursive:true,force:true}) })
describe('Office IPC receipts stay pinned to the version that actually committed', () => {
 async function openDraft() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'office-snapshot-')); roots.push(directory)
  const filename = path.join(directory, 'snapshot.docx'), host = new DocumentHostService(path.join(directory, 'owner'))
  runtime.host = host
  const original = (await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before' }] })).bytes
  await fs.writeFile(filename, original)
  const snapshot = (await operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true }))!
  return { filename, original, snapshot, service: new OfficeFileService(host) }
 }
 const draftEdit = (text: string): Extract<OfficeContentRequest, { operation: 'edit' }> =>
  ({ format: 'docx', operation: 'edit', edits: [{ type: 'paragraph', index: 0, text }] })
 it('detaches a task-owned Office draft without invalidating its captured editing target', async () => {
  const { filename, snapshot, service } = await openDraft()
  const host = runtime.host, runId = 'office-detach-fixture'
  await host.files.registerRoot(path.dirname(filename))
  host.agentFiles.captureOfficeDraftTargets(runId, { openFiles: [], references: [], officeCard: snapshot.binding })
  const hasReferences = (target: string) => host.agentFiles.hasOfficeDraftReference(target)
  await operateOfficeDocument({ type: 'office-document.close', path: filename, discard: false }, hasReferences)
  expect(service.verifyDraftSession(snapshot.binding)).toBe(filename)
  const result = await service.edit(snapshot.binding, draftEdit('After tab close'), { actor: 'ai' })
  await service.saveWorking(result.binding)
  const reopened = (await operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true }))!
  expect(JSON.stringify(reopened.inspection)).toContain('After tab close')
  expect(reopened.history.entries.map(entry => entry.actor)).toEqual(['ai'])
  host.agentFiles.releaseRun(runId)
  await operateOfficeDocument({ type: 'office-document.close', path: filename, discard: false }, hasReferences)
  expect(() => service.verifyDraftSession(reopened.binding)).toThrow('已关闭')
 }, 15_000)
 it('refreshes a read-only snapshot when the same draft advances during worker inspection', async () => {
  const { filename, original, snapshot, service } = await openDraft()
  const inspect = officeWorker.inspectOfficeContentOffThread
  let accepted = snapshot.binding
  vi.spyOn(officeWorker, 'inspectOfficeContentOffThread').mockImplementationOnce(async (...args) => {
   const inspection = await inspect(...args)
   accepted = (await service.edit(snapshot.binding, draftEdit('During read'), { actor: 'human' })).binding
   return inspection
  })
  const read = (await operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true }))!
  expect(read.binding).toEqual(accepted)
  expect(read.inspection).toEqual(inspectOfficeContent(read.bytes, 'docx'))
  expect(JSON.stringify(read.inspection)).toContain('During read')
  expect(read.history.entries.map(entry => entry.actor)).toEqual(['human'])
  expect(read.draftDirty).toBe(true)
  expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
 }, 15_000)
 it('does not reopen or adopt a replacement session while refreshing a read', async () => {
  const { filename, snapshot, service } = await openDraft()
  const inspect = officeWorker.inspectOfficeContentOffThread
  let replacement = snapshot.binding
  vi.spyOn(officeWorker, 'inspectOfficeContentOffThread').mockImplementationOnce(async (...args) => {
   const inspection = await inspect(...args)
   await service.closeWorking(filename, true)
   replacement = await service.bindWorking(filename, true)
   return inspection
  })
  await expect(operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true })).rejects.toThrow('会话已改变')
  expect(await service.bindWorking(filename)).toEqual(replacement)
  expect(replacement.fileVersion).not.toBe(snapshot.binding.fileVersion)
 }, 15_000)
 it.each([{ label: 'continuous draft changes', error: new OfficeDraftUpdatedError(), calls: 3 },
  { label: 'a real inspection failure', error: new Error('worker parse failure'), calls: 1 }])
 ('keeps retries bounded and preserves $label', async ({ error, calls }) => {
  const { filename } = await openDraft()
  const inspect = vi.spyOn(OfficeFileService.prototype, 'inspect').mockRejectedValue(error)
  await expect(operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true })).rejects.toBe(error)
  expect(inspect).toHaveBeenCalledTimes(calls)
 }, 15_000)
 it('does not refresh a draft mutation receipt to acknowledge a later edit', async () => {
  const { filename, original, snapshot, service } = await openDraft()
  const edit = OfficeFileService.prototype.edit
  vi.spyOn(OfficeFileService.prototype, 'edit').mockImplementationOnce(async function (this: OfficeFileService, ...args) {
   const accepted = await edit.apply(this, args)
   await edit.call(this, accepted.binding, draftEdit('Later AI'), { actor: 'ai' })
   return accepted
  })
  await expect(operateOfficeDocument({ type: 'office-document.edit', binding: snapshot.binding, content: draftEdit('Human') })).rejects.toBeInstanceOf(OfficeDraftUpdatedError)
  const latest = await service.bindWorking(filename)
  expect(JSON.stringify((await service.inspect(latest, 'docx')).inspection)).toContain('Later AI')
  expect((await service.history(latest)).entries.map(entry => entry.actor)).toEqual(['human', 'ai'])
  expect(await fs.readFile(filename)).toEqual(Buffer.from(original))
 }, 15_000)
 it('discards an open draft after the original is removed without accessing the former path', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'office-close-missing-')); roots.push(directory)
  const filename = path.join(directory, 'removed.docx'), host = new DocumentHostService(path.join(directory, 'owner'))
  runtime.host = host
  const original = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: 'Before' }] })
  await fs.writeFile(filename, original.bytes)
  const draft = await operateOfficeDocument({ type: 'office-document.open', path: filename, draft: true })
  const staged = await operateOfficeDocument({ type: 'office-document.edit', binding: draft!.binding,
    content: { format: 'docx', edits: [{ type: 'paragraph', index: 0, text: 'Draft' }] } })
  await fs.unlink(filename)
  runtime.authorize.mockClear()
  await expect(operateOfficeDocument({ type: 'office-document.close', path: filename, discard: false })).rejects.toThrow('未保存')
  await expect(operateOfficeDocument({ type: 'office-document.close', path: filename, discard: true })).resolves.toBeUndefined()
  expect(runtime.authorize).not.toHaveBeenCalled()
  expect(() => new OfficeFileService(host).verifyDraftTarget(staged!.binding)).toThrow('已关闭')
 }, 15_000)
 it.each(['pptx','docx','xlsx'] as const)('does not acknowledge a later writer as the %s human save', async format => {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'office-receipt-'));roots.push(directory)
  const workspace=path.join(directory,'workspace');await fs.mkdir(workspace)
  const source:OfficeContentRequest=format==='pptx'?{format,operation:'create',slides:[{title:'Before'}]}:
    format==='docx'?{format,operation:'create',blocks:[{type:'paragraph',text:'Before'}]}:{format,operation:'create',sheets:[{name:'Sheet1',rows:[['Before']]}]}
  const filename=path.join(workspace,'race.'+format),original=(await applyOfficeContent(undefined,source)).bytes
  await fs.writeFile(filename,original)
  const host=new DocumentHostService(path.join(directory,'owner'));runtime.host=host;await host.files.registerRoot(workspace)
  const binding=await host.artifacts.bind(filename)
  const edit=(text:string):Extract<OfficeContentRequest,{operation:'edit'}>=>format==='pptx'?{format,operation:'edit',edits:[{slide:0,shape:'title',text}]}:
    format==='docx'?{format,operation:'edit',edits:[{type:'paragraph',index:0,text}]}:{format,operation:'edit',edits:[{sheet:'Sheet1',cell:'A1',value:text}]}
  const originalEdit=OfficeFileService.prototype.edit
  if(format==='pptx'){
   const originalCommit=OfficeFileService.prototype.commitCandidate
   vi.spyOn(OfficeFileService.prototype,'commitCandidate').mockImplementationOnce(async function(this:OfficeFileService,...args){
    const accepted=await originalCommit.apply(this,args)
    await originalEdit.call(this,accepted.binding,edit('Later AI'),{actor:'ai'})
    return accepted
   })
   const candidate=(await applyOfficeContent(original,edit('Human'))).bytes
   await expect(readPptxPreview({type:'pptx-preview.commit',binding,bytes:Uint8Array.from(candidate)})).rejects.toThrow(/绑定已失效|磁盘文件已改变/)
  }else{
   vi.spyOn(OfficeFileService.prototype,'edit').mockImplementationOnce(async function(this:OfficeFileService,...args){
    const accepted=await originalEdit.apply(this,args)
    await originalEdit.call(this,accepted.binding,edit('Later AI'),{actor:'ai'})
    return accepted
   })
   await expect(operateOfficeDocument({type:'office-document.edit',binding,content:edit('Human')})).rejects.toThrow(/绑定已失效|磁盘文件已改变/)
  }
  const latest=await host.artifacts.bind(filename),read=inspectOfficeContent(await host.artifacts.read(latest),format)
  expect(JSON.stringify(read)).toContain('Later AI')
  expect((await new OfficeFileService(host).history(latest)).entries.map(e=>e.actor)).toEqual(['human','ai'])
 }, 20000)
})
