import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { glxOfficeSession } from './glxOfficeSession'

export const page = (id: string, path: string) => ({ id, path, title: id, width: 1280, height: 720 })
export const block = (id: string, path: string, pageId = 'start') =>
  ({ id, path, pageId, frame: { x: 30, y: 40, w: 640, h: 360, z: 1 } })

export async function programSession(files: Record<string, string | Uint8Array>) {
  const scope = await glxOfficeSession(files)
  const gateway = await scope.gateway()
  const raw = (verb: string, input: object) => gateway.tool('file.' + verb, { source: 'project', ...input })
  async function file(verb: string, input: object) {
    const result = await raw(verb, input)
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return result.data as {
      path: string; content: string; version: string; revision: number; nextOffset?: number
      matches: { path: string; excerpt: string; range: { from: number; to: number } }[]
    }
  }
  const project = (operations: ProjectEditInput['operations']) => gateway.tool('project.edit', {
    operationId: randomUUID(), expectedRevision: scope.session.revision, operations,
  })
  async function author(path: string, oldText: string, newText: string) {
    const p = scope.snapshot()
    const source = p.files[path]
    if (typeof source !== 'string') throw new Error('Missing text member ' + path)
    expect(source).toContain(oldText)
    await scope.session.commit({ ...p, files: { ...p.files, [path]: source.replace(oldText, newText) } }, scope.session.revision)
  }
  return { ...scope, ...gateway, raw, file, project, author }
}
