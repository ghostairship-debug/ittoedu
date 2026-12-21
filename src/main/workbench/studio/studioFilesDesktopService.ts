import { lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { studioChunkBytes, studioGeneratedName, type StudioFilesAPI } from '../../../shared/workbench/studioFiles'

const workspaceId = z.uuid()
const generated = z.string().regex(studioGeneratedName)
const file = { workspaceId, name: z.union([z.literal('story.json'), z.literal('design.json'), z.literal('clip.json'), generated]) }
const offset = z.int().nonnegative()
const upload = z.uuid()
const request = z.discriminatedUnion('type', [
  z.strictObject({ ...file, type: z.literal('size') }),
  z.strictObject({ ...file, type: z.literal('read'), offset }),
  z.strictObject({ ...file, type: z.literal('write'), upload, offset, final: z.boolean(),
    bytes: z.instanceof(Uint8Array).refine(data => data.byteLength <= studioChunkBytes) }),
  z.strictObject({ ...file, type: z.literal('abort'), upload }),
  z.strictObject({ workspaceId, name: generated, type: z.literal('remove') }),
])

/** The directory is a private sibling of the conversation store, not an
 * author folder. A manifest appears only after the last chunk is written. */
export function studioFilesIn(directory: string, registered: (workspaceId: string) => Promise<boolean>): StudioFilesAPI {
  const opened = new Set<string>()
  return async raw => {
    const input = request.parse(raw)
    const root = join(directory, input.workspaceId)
    if (!opened.has(root)) {
      if (!await registered(input.workspaceId)) throw new Error('此工作区不存在。')
      await mkdir(root, { recursive: true })
      if (!(await lstat(root)).isDirectory()) throw new Error('工作区目录无效。')
      opened.add(root)
    }
    const path = join(root, input.name)
    if (input.type === 'remove') {
      await rm(path, { force: true })
      return
    }
    if (input.type === 'read' || input.type === 'size') {
      const info = await lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
      if (!info) return
      if (!info.isFile()) throw new Error('工作区文件无效。')
      if (input.type === 'size') return { size: info.size }
      if (input.offset > info.size) throw new Error('工作区文件已改变。')
      const handle = await open(path, 'r')
      try {
        const bytes = new Uint8Array(Math.min(studioChunkBytes, info.size - input.offset))
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, input.offset)
        return { size: info.size, bytes: bytes.subarray(0, bytesRead) }
      } finally { await handle.close() }
    }
    const staging = path + '.' + input.upload + '.part'
    if (input.type === 'abort') {
      await rm(staging, { force: true })
      return
    }
    const handle = await open(staging, input.offset === 0 ? 'wx' : 'r+')
    try {
      if ((await handle.stat()).size !== input.offset) throw new Error('工作区文件分片顺序不一致。')
      let written = 0
      while (written < input.bytes.length) {
        const { bytesWritten } = await handle.write(input.bytes, written, input.bytes.length - written, input.offset + written)
        if (!bytesWritten) throw new Error('未能完整写入工作区文件。')
        written += bytesWritten
      }
    } finally { await handle.close() }
    if (input.final) await rename(staging, path)
  }
}

let files: StudioFilesAPI | undefined
export async function operateStudioFiles(raw: unknown) {
  if (!files) {
    const [{ app }, { executionDesktopService }] = await Promise.all([import('electron'), import('../execution/ExecutionDesktopService.js')])
    files ??= studioFilesIn(join(app.getPath('userData'), 'workbench-v2', 'studio'),
      async id => !!await (await executionDesktopService()).conversations.readWorkspace(id))
  }
  return files(raw as Parameters<StudioFilesAPI>[0])
}
