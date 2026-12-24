// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { MediaFilesService } from '../../src/main/workbench/mediaFiles/MediaFilesService'
import { MediaFileDraft } from '../../src/renderer/documentFiles/media/mediaFileDraft'

async function openPhoto() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'current-image-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  const workspaceRoot = path.join(root, 'workspace')
  await fs.mkdir(workspaceRoot)
  const host = new DocumentHostService(path.join(root, 'state'))
  await host.files.registerRoot(workspaceRoot)
  const source = path.join(workspaceRoot, 'photo.png')
  const png = await sharp({ create: { width: 36, height: 20, channels: 3, background: '#008080' } })
    .composite([{ input: { create: { width: 6, height: 6, channels: 3, background: '#ffffff' } }, left: 0, top: 0 }])
    .png().toBuffer()
  await fs.writeFile(source, png)
  const binding = await host.artifacts.bind(source)
  const service = new MediaFilesService(host.artifacts)
  const draft = new MediaFileDraft(await service.open(binding), {
    preview: (key, operations) => service.preview(key, operations),
    save: (key, operations) => service.save(key, operations),
    reload: key => service.open(host.artifacts.resolveBinding(key)),
  })
  const context = { runId: 'read-photo', workspaceRoot, permission: 'read-only' as const }
  host.setMediaCopyPreparer(async (filename, kind) => {
    expect([filename, kind]).toEqual([source, 'file'])
    return [draft.captureCopyDraft()]
  })
  return { host, source, binding, draft, context }
}

it('uses the unsaved image gestures for current material while explicit disk reads retain the original', async () => {
  const { host, source, binding, draft, context } = await openPhoto()
  const read = () => host.agentFiles.readCurrentMaterial(context, source, binding)
  expect((await read()).version).toBe(binding.fileVersion)
  await draft.apply({ type: 'image.rotate', degrees: 90 })
  expect(draft.read().preview.content).toMatchObject({ width: 20, height: 36 })
  const rotated = await read()
  expect.soft(await sharp(rotated.bytes).metadata()).toMatchObject({ width: 20, height: 36 })
  expect.soft(rotated.version).not.toBe(binding.fileVersion)
  expect((await read()).version).toBe(rotated.version)
  await draft.apply({ type: 'image.flip', direction: 'horizontal' })
  expect.soft((await read()).version).not.toBe(rotated.version)
  await draft.undo()
  expect((await read()).version).toBe(rotated.version)
  const [disk] = await freezeTaskInputs([source], {
    assertActive() {}, isMaterial: () => false,
    material: async () => { throw new Error('unexpected attachment') },
    authorize: file => host.agentFiles.authorizeTaskInput(context, file),
    opened: file => host.readOpenedTaskInput(file),
    currentMedia: async () => { throw new Error('disk reads must skip drafts') },
    disk: file => host.agentFiles.readAuthorizedFile(context, file),
  }, { sourceVersion: 'disk' })
  expect(disk.version).toBe(binding.fileVersion)
  expect(await sharp(disk.bytes).metadata()).toMatchObject({ width: 36, height: 20 })
  expect(draft.captureCopyDraft().operations).toEqual([{ type: 'image.rotate', degrees: 90 }])
})

it('rejects stale bindings and ambiguous open image drafts without falling back to the disk image', async () => {
  const { host, source, binding, draft, context } = await openPhoto()
  await draft.apply({ type: 'image.rotate', degrees: 90 })
  const read = (expected = binding) => host.agentFiles.readCurrentMaterial(context, source, expected)
  await expect.soft(read({ ...binding, bindingVersion: binding.bindingVersion + 1 })).rejects.toThrow()
  await expect.soft(read({ ...binding, fileVersion: 'old-version' })).rejects.toThrow()
  host.setMediaCopyPreparer(async () => [draft.captureCopyDraft(), draft.captureCopyDraft()])
  await expect(read()).rejects.toThrow()
})
