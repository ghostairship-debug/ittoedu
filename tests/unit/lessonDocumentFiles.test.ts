// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestLessonDocumentFiles as createLessonDocumentFiles } from '../helpers/markdownDocumentHost'
import type { DocumentFileRef } from '../../src/shared/document/ports'
import { lessonDocumentRequestSchema } from '../../src/shared/lessonDocumentDesktop'

describe('lessonDocumentFiles real disk', () => {
  let directory: string, lessonDirectory: string, ref: DocumentFileRef, files: ReturnType<typeof createLessonDocumentFiles>
  const hosts: (typeof files.documents)[] = []
  function openFiles(validateTarget: (target: DocumentFileRef) => Promise<void> = async () => {}) {
    const instance = createLessonDocumentFiles({ recoveryDirectory: path.join(directory, 'recovery'), validateTarget })
    hosts.push(instance.documents)
    return instance
  }
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson-doc-'))
    lessonDirectory = path.join(directory, 'lesson')
    ref = { kind: 'lesson', lessonId: 'lesson-a', lessonDirectory, relativePath: 'plan.md' }
    await fs.mkdir(lessonDirectory)
    files = openFiles(async target => {
      if (target.kind !== 'lesson' || target.lessonId !== 'lesson-a') throw new Error('wrong lesson')
    })
  })
  afterEach(async () => {
    const resolved = path.resolve(directory)
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('lesson-doc-')) throw new Error('Unexpected test directory')
    // Keep both hosts alive through the recovery assertions. Closing through
    // Main drains their deferred journal index writes before removing the fixture.
    for (const documents of hosts.splice(0).reverse()) {
      for (const { documentId } of await documents.list()) await documents.close(documentId, true)
    }
    await fs.rm(resolved, { recursive: true, force: true })
  })
  const save = (source: string, expectedVersion: Awaited<ReturnType<typeof files.openDocument>>['version'] | null = null, operationId = source) => files.saveDocument({ ref, source, expectedVersion, operationId, attachments: [] })
  it.runIf(process.platform === 'win32')('keeps K.md and K.md separate when opening, saving and restoring drafts through lesson files', async () => {
    const first = { kind: 'file' as const, path: path.join(lessonDirectory, 'K.md') }
    const second = { kind: 'file' as const, path: path.join(lessonDirectory, 'K.md') }
    await fs.writeFile(first.path, '原件')
    await fs.writeFile(second.path, '副本', { flag: 'wx' })
    const view = openFiles()
    const original = await view.openDocument(first)
    await view.preserveDraft(first, '未存稿', original.version)
    const copy = await view.openDocument(second)
    expect(copy.source).toBe('副本')
    expect((await view.saveDocument({ ref: second, expectedVersion: copy.version, source: '已改副本', operationId: 'save-copy', attachments: [] })).status).toBe('saved')
    expect(await fs.readFile(first.path, 'utf8')).toBe('原件')
    expect(await fs.readFile(second.path, 'utf8')).toBe('已改副本')
    const restarted = openFiles()
    expect((await restarted.openDocument(second)).source).toBe('已改副本')
    expect((await restarted.openDocument({ kind: 'file', path: path.join(lessonDirectory, 'k.md') })).source).toBe('未存稿')
  })
  it('does not dispatch to a document rebound by Save As between listing and reading', async () => {
    await save('原稿')
    const version = (await files.openDocument(ref)).version
    const target = path.join(lessonDirectory, 'copy.md')
    const list = files.documents.list.bind(files.documents)
    vi.spyOn(files.documents, 'list').mockImplementationOnce(async () => {
      const before = await list()
      await files.documents.save(before[0]!.documentId, target)
      return before
    })
    const dispatch = vi.spyOn(files.documents, 'dispatch')
    expect(await save('仅原件', version)).toMatchObject({ status: 'failed', message: '文件位置已改变，请重新读取' })
    expect(dispatch).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(lessonDirectory, 'plan.md'), 'utf8')).toBe('原稿')
    expect(await fs.readFile(target, 'utf8')).toBe('原稿')
  })
  it('opens the target recovery without decoding unrelated recovery models', async () => {
    await save('磁盘稿')
    const disk = await files.openDocument(ref)
    await files.preserveDraft(ref, '未保存稿', disk.version)
    const restarted = openFiles()
    const legacy = vi.spyOn(restarted.documents, 'recoverable').mockRejectedValue(new Error('无关文档恢复记录无法解码'))
    expect((await restarted.openDocument(ref)).source).toBe('未保存稿')
    expect(await fs.readFile(path.join(lessonDirectory, 'plan.md'), 'utf8')).toBe('磁盘稿')
    expect(legacy).not.toHaveBeenCalled()
  })
  it('reports a target recovery failure without opening its older saved file', async () => {
    await save('磁盘稿')
    const disk = await files.openDocument(ref)
    await files.preserveDraft(ref, '未保存稿', disk.version)
    const restarted = openFiles()
    const recovery = (await restarted.documents.recoverySummaries!())[0]!
    const restore = vi.spyOn(restarted.documents, 'restore').mockRejectedValue(new Error('目标恢复记录无法解码，原记录保留'))
    const open = vi.spyOn(restarted.documents, 'open')
    await expect(restarted.openDocument(ref)).rejects.toThrow('目标恢复记录无法解码，原记录保留')
    expect(restore).toHaveBeenCalledWith(recovery.documentId)
    expect(open).not.toHaveBeenCalled()
  })
  it('reads a subdirectory Markdown resource from its actual file directory before the document exists', async () => {
    const subdirectory = path.join(lessonDirectory, 'sub')
    await fs.mkdir(subdirectory)
    await fs.writeFile(path.join(lessonDirectory, 'image.png'), new Uint8Array([1]))
    await fs.writeFile(path.join(subdirectory, 'image.png'), new Uint8Array([2]))
    const nested = { kind: 'lesson' as const, lessonId: 'lesson-a', lessonDirectory, relativePath: 'sub/plan.md' }
    expect(await files.readResource(nested, 'image.png')).toMatchObject({ bytes: new Uint8Array([2]) })
  })
  it('does not treat merely viewing and preserving unchanged invalid Markdown as pending recovery', async () => {
    const source = '- 首项\n  - 嵌套项\n'
    await save(source)
    const disk = await files.openDocument(ref)
    await files.preserveDraft(ref, source, disk.version)
    expect(await files.readRecovery(ref)).toBeNull()
    const saved = await files.saveDocument({ ref, expectedVersion: disk.version, source: '- 平铺项\n', operationId: 'next-stage', attachments: [] })
    expect(saved.status).toBe('saved')
  })
  it('protects real unsaved content against an obsolete save version even when disk still matches', async () => {
    await save('磁盘稿')
    const disk = await files.openDocument(ref)
    await files.preserveDraft(ref, '教师未保存稿', disk.version)
    const result = await files.saveDocument({ ref, expectedVersion: disk.version, source: '模型第二稿', operationId: 'blocked-stage', attachments: [] })
    expect(result.status).toBe('conflict')
    expect((await files.openDocument(ref)).source).toBe('教师未保存稿')
    expect(await fs.readFile(path.join(lessonDirectory, 'plan.md'), 'utf8')).toBe('磁盘稿')
    expect((await files.readRecovery(ref))?.source).toBe('教师未保存稿')
  })
  it('saves manually authored invalid Markdown without an obsolete authoring-stage gate', async () => {
    await save('原稿')
    const invalidSource = '```cw-object-v1\n{not-json}\n```\n'
    const ordinary = await files.saveDocument({ ref, source: invalidSource, expectedVersion: (await files.openDocument(ref)).version, operationId: 'ordinary-invalid', attachments: [] })
    expect(ordinary.status).toBe('saved')
    expect((await files.openDocument(ref)).source).toBe(invalidSource)
  })
  it('rejects every retired candidate operation at the public schema boundary', () => {
    const target = { kind: 'file', path: path.join(lessonDirectory, 'plan.md') }
    for (const operation of ['read-ai-records', 'clear-ai-records', 'invalidate', 'prepare', 'apply', 'revert']) {
      expect(lessonDocumentRequestSchema.safeParse({ operation, ref: target }).success, operation).toBe(false)
    }
    expect(lessonDocumentRequestSchema.safeParse({ operation: 'open', ref: target }).success).toBe(true)
    for (const method of ['prepareAiEdit', 'applyAiEdit', 'revertAiEdit', 'readAiRecords', 'clearAiRecords', 'invalidateAiEdits', 'saveDocumentIfNoRecovery']) {
      expect(files, method).not.toHaveProperty(method)
    }
  })
  it('compares pending attachment bytes rather than treating every attachment entry as unsaved', async () => {
    await files.saveDocument({ ref, source: '![图](image.png)', expectedVersion: null, operationId: 'asset-base', attachments: [{ relativePath: 'image.png', bytes: new Uint8Array([1, 2]) }] })
    const disk = await files.openDocument(ref)
    await files.preserveDraft(ref, disk.source, disk.version, [{ relativePath: 'image.png', bytes: new Uint8Array([1, 2]) }])
    expect(await files.readRecovery(ref)).toBeNull()
    await expect(files.preserveDraft(ref, disk.source, disk.version, [{ relativePath: 'image.png', bytes: new Uint8Array([1, 3]) }])).rejects.toThrow('附件路径')
    await files.preserveDraft(ref, '![图](new-image.png)', disk.version, [{ relativePath: 'new-image.png', bytes: new Uint8Array([1, 3]) }])
    expect((await files.readRecovery(ref))?.attachments).toHaveLength(2)
  })
  it('serializes simultaneous CAS and restores only the committed result after restart', async () => {
    expect((await save('原稿')).status).toBe('saved')
    const disk = await files.openDocument(ref)
    const results = await Promise.all([save('甲', disk.version), save('乙', disk.version)])
    expect(results.map(result => result.status)).toEqual(['saved', 'conflict'])
    expect((await files.openDocument(ref)).source).toBe('甲')
    const restarted = openFiles()
    expect(await restarted.readRecovery(ref)).toBeNull()
    expect((await restarted.openDocument(ref)).source).toBe('甲')
  })
  it('prepares attachments before markdown and detects attachment-only changes', async () => {
    const result = await files.saveDocument({ ref, source: '![图](assets/a.png)', expectedVersion: null, operationId: 'image', attachments: [{ relativePath: 'assets/a.png', bytes: new Uint8Array([1, 2]) }] })
    expect(result.status).toBe('saved')
    const disk = await files.openDocument(ref)
    expect(disk.version.attachments).toHaveLength(1)
    await fs.writeFile(path.join(lessonDirectory, 'assets/a.png'), new Uint8Array([3]))
    expect((await save('新稿', disk.version)).status).toBe('conflict')
  })
  it('preserves recoverable source on write failure and confines document paths', async () => {
    const result = await files.saveDocument({ ref: { kind: 'lesson', lessonId: 'lesson-a', lessonDirectory, relativePath: '../outside.md' }, source: '草稿', expectedVersion: null, operationId: 'bad', attachments: [] })
    expect(result).toMatchObject({ status: 'failed', recovery: 'failed' })
    await expect(fs.access(path.join(directory, 'outside.md'))).rejects.toThrow()
  })
  it('queries the original canonical receipt after restart without replaying already written content', async () => {
    await save('原稿')
    const version = (await files.openDocument(ref)).version
    await save('恢复稿', version, 'interrupted')
    const document = (await files.documents.list())[0]!
    const restarted = openFiles()
    await restarted.documents.restore(document.documentId)
    expect(await restarted.documents.lookup(document.documentId, 'interrupted')).toMatchObject({ status: 'applied', revision: document.revision })
    expect(await files.readRecovery(ref)).toBeNull()
    expect((await restarted.openDocument(ref)).source).toBe('恢复稿')
    expect((await restarted.documents.read(document.documentId)).undoDepth).toBe(document.undoDepth)
  })
  it('retains ordinary Markdown dangling links without inventing attachment bytes', async () => {
    await save('原稿')
    const disk = await files.openDocument(ref)
    expect((await save('![missing](assets/missing.png)', disk.version)).status).toBe('saved')
    expect((await files.openDocument(ref)).source).toBe('![missing](assets/missing.png)')
    await expect(fs.access(path.join(lessonDirectory, 'assets/missing.png'))).rejects.toThrow()
  })
  it('retains pending attachment bytes with recovery and reads resources only inside the lesson', async () => {
    await save('原稿')
    const version = (await files.openDocument(ref)).version
    const attachments = [{ relativePath: 'assets/a.png', bytes: new Uint8Array([1, 2, 3]) }]
    await files.preserveDraft(ref, '![图](assets/a.png)', version, attachments)
    await expect(fs.access(path.join(lessonDirectory, 'assets/a.png'))).rejects.toThrow()
    const recovered = await files.readRecovery(ref)
    expect(recovered?.source).toBe('![图](assets/a.png)')
    expect(await fs.readFile(path.join(lessonDirectory, 'plan.md'), 'utf8')).toBe('原稿')
    expect(recovered?.attachments).toEqual(attachments)
    await files.saveDocument({ ref, source: recovered!.source, expectedVersion: recovered!.expectedVersion, operationId: 'resource', attachments: recovered!.attachments! })
    expect(await files.readResource(ref, 'assets/a.png')).toEqual({ bytes: attachments[0]!.bytes, mime: 'image/png', filename: 'a.png' })
    await expect(files.readResource(ref, '../outside.png')).rejects.toThrow()
  })
})
