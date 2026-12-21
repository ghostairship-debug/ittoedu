// @vitest-environment node
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesDesktopService } from '../../src/main/workbench/workspaceFilesDesktopService'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { readWorkspaceMediaDrag } from '../../src/renderer/lessonWorkspace/workspaceMediaDrag'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
vi.mock('electron', () => ({ app: {}, dialog: {} }))
const roots: string[] = []
const services: WorkspaceFilesDesktopService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) service.dispose()
  for (const root of roots.splice(0)) {
    if (!path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)) throw Error('Unexpected workspace')
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('reads an authorized media handle with picker content checks and never returns a path', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'g20-media-drop-'))
  roots.push(directory)
  const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iKisAAAAASUVORK5CYII=', 'base64'))
  await fs.writeFile(path.join(directory, 'photo.png'), image)
  await fs.writeFile(path.join(directory, 'fake.png'), 'not an image')
  await fs.writeFile(path.join(directory, 'note.md'), '# Notes')
  const service = new WorkspaceFilesDesktopService(new WorkspaceFiles())
  services.push(service)
  const root = await service.authorizeRoot(directory)
  const listed = await service.operate({ type: 'list', workspaceId: root.workspaceId, directoryEntryId: root.rootEntryId })
  const id = (name: string) => {
    const entry = listed.entries.find(item => item.status === 'accessible' && item.name === name)
    if (!entry || entry.status !== 'accessible') throw new Error(`Missing ${name}`)
    return entry.entryId
  }
  const read = await service.operate({ type: 'read-media', workspaceId: root.workspaceId, entryId: id('photo.png') })
  expect(read).toMatchObject({ workspaceId: root.workspaceId, name: 'photo.png', mimeType: 'image/png', mediaKind: 'image' })
  expect(read.bytes).toEqual(image)
  expect(read).not.toHaveProperty('path')
  await expect(service.operate({ type: 'read-media', workspaceId: root.workspaceId, entryId: id('fake.png') })).rejects.toThrow()
  await expect(service.operate({ type: 'read-media', workspaceId: root.workspaceId, entryId: id('note.md') })).rejects.toThrow('不是受支持的图片、视频或音频')
  await expect(service.operate({ type: 'read-media', workspaceId: 'foreign', entryId: id('photo.png') })).rejects.toThrow('工作空间尚未授权')
})

it('reads the entire media selection before one callback, and rejects a failed member without partial commit', async () => {
  let rejectSecond = true
  const api = Object.assign(async (request: WorkspaceFilesRequest): Promise<unknown> => {
    if (request.type === 'root') return { workspaceId: 'workspace', rootEntryId: 'root', resolvedPath: 'C:\\lesson' }
    if (request.type === 'resolve') return { workspaceId: 'workspace', entryId: request.entryId, kind: 'file', resolvedPath: `C:\\lesson\\${request.entryId}.png` }
    if (request.type === 'read-media') {
      if (request.entryId === 'second' && rejectSecond) throw new Error('第二张图片已经损坏')
      return { workspaceId: 'workspace', entryId: request.entryId, name: `${request.entryId}.png`, mimeType: 'image/png', mediaKind: 'image', bytes: new Uint8Array([137, 80, 78, 71]) }
    }
    throw new Error(`Unexpected ${request.type}`)
  }) as WorkspaceFilesAPI
  const source = { directory: 'C:\\lesson', files: api }
  const raw = JSON.stringify({ version: 1, workspaceId: 'workspace', entryIds: ['first', 'second'] })
  const commit = vi.fn()
  const drop = () => readWorkspaceMediaDrag(raw, source.directory, api).then(commit)
  await expect(drop()).rejects.toThrow('“second.png”：第二张图片已经损坏')
  expect(commit).not.toHaveBeenCalled()
  rejectSecond = false
  await drop()
  expect(commit).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ entryId: 'first' }), expect.objectContaining({ entryId: 'second' }),
  ])
  await expect(readWorkspaceMediaDrag(raw.replace('"workspace"', '"other"'), source.directory, api).then(commit))
    .rejects.toThrow('媒体不属于当前工作空间')
  expect(commit).toHaveBeenCalledTimes(1)
})
