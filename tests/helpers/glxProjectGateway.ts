import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import type { ProjectEditInput } from '../../src/core/v2/projectEdit'
import { applyProjectEditToSession } from '../../src/main/workbench/glx/GlxV2ProjectAdapter'
import { glxOfficeSession } from './glxOfficeSession'

type Operations = ProjectEditInput['operations']

export const page = (id: string, title = id, path = id + '.html') =>
  ({ id, title, path, width: 1280, height: 720 })
export const block = (id: string, path: string, pageId = 'start', x = 40) =>
  ({ id, path, pageId, shared: true, frame: { x, y: 60, w: 320, h: 180, z: 1 } })

export async function glxProjectGateway(files: ProjectData['files'] = {}) {
  const h = await glxOfficeSession({ 'index.html': '<p>保留人工内容</p>', ...files })
  const { tool, runId } = await h.gateway()
  const request = (operations: Operations, expectedRevision = h.session.revision) =>
    ({ operationId: randomUUID(), expectedRevision, operations })
  const human = (operations: Operations) => applyProjectEditToSession(h.owner, request(operations), { actor: 'human' })
  const humanWrite = (path: string, content: string) => {
    const data = h.snapshot()
    data.files[path] = content
    return h.session.commit(data, h.session.revision)
  }
  const data = async <T>(name: string, input: object): Promise<T> => {
    const result = await tool(name, input)
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    return result.data as T
  }
  const section = async <K extends 'deck' | 'canvas' | 'bindings'>(section: K) =>
    (await data<{ content: ProjectData[K] }>('file.read', { source: 'project', section })).content
  const readSource = (path: string) => data<{ path: string; version: string; content: string; revision: number }>(
    'file.read', { source: 'project', path })
  const change = async (operations: Operations, revision?: number) => {
    const input = request(operations, revision)
    const result = await data<{ revision: number; pageCount: number }>('project.edit', input)
    expect(result).toMatchObject({ status: 'applied', operationId: input.operationId, documentId: h.documentId, revision: h.session.revision })
    return result
  }
  const patch = (path: string, edit: object) => tool('file.patch', { source: 'project', path, ...edit })
  const write = (path: string, content: string, expectedVersion?: string) =>
    tool('file.write', { source: 'project', mode: 'replace', path, content, expectedVersion })
  return { ...h, tool, runId, request, human, humanWrite, data, section, readSource, change, patch, write }
}
