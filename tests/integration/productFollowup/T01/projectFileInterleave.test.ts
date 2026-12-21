// @vitest-environment node
import { appendRootContainers } from '../../../helpers/glxWorkFixture'
import { componentSurfaces } from '../../../../src/shared/contracts/component-platform/project'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { createBlankCourseProjectV10 } from '../../../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../../../src/core/drivers/courseV10Operations'
import { componentProjectFiles } from '../../../../src/core/projectFiles/componentPlatform'
import { TEXT_DEFINITION , textDataEdit } from '../../../../src/components/text/adapters'
import { createTextComponentData } from '../../../../src/components/text/data'
import type { DocumentSnapshot } from '../../../../src/shared/workbench/document'

function course(snapshot: DocumentSnapshot) {
  if (snapshot.model.kind !== 'course-v10') throw new Error('V10 fixture required')
  return snapshot.model
}
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'followup-t01-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  const project = createBlankCourseProjectV10('真实内容应用')
  return { directory, host, project }
}
async function run(host: DocumentHostService, snapshot: DocumentSnapshot, directory: string) {
  await host.tools.beginRun({ runId: 'agent', actor: 'agent', documents: [{ documentId: snapshot.documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: directory } })
  let serial = 0
  return (name: string, input: unknown) => host.tools.executeOrdinary('agent', `call-${++serial}`, { name, input })
}

it('creates the program once and patches exact original spans in a single undoable edit', async () => {
  const { directory, host, project } = await fixture()
  try {
    const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '程序.glx')
    const tool = await run(host, initial, directory), current = () => host.internalAPI.read(initial.documentId)
    const file = { source: 'project', path: 'entry.html' }
    const content = '<!doctype html><html><body><h1>标题</h1><p>甲</p><p>甲</p><footer>乙</footer></body></html>'
    expect(await tool('file.write', { ...file, mode: 'create', content })).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const created = await current()
    expect(await tool('file.write', { ...file, mode: 'create', content: '不覆盖' })).toMatchObject({ kind: 'error', code: 'already-exists' })
    const grep = await tool('file.grep', { ...file, query: '甲' })
    if (grep.kind !== 'read') throw new Error(JSON.stringify(grep))
    const { matches, version } = grep.data as { matches: { offset: number }[]; version: string }
    expect(matches).toHaveLength(2)
    const from = matches[1]!.offset
    const edits = [{ oldText: '甲', newText: '乙', range: { from, to: from + 1 } }, { oldText: '乙', newText: '丙' }]
    expect(await tool('file.patch', { ...file, edits: [edits[0], { oldText: '不存在', newText: '拒绝' }] }))
      .toMatchObject({ kind: 'error', data: { commit: 'not_committed' } })
    expect(await current()).toEqual(created)
    expect(await tool('file.patch', { ...file, expectedVersion: version, edits })).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const changed = await current()
    expect(changed.undoDepth).toBe(created.undoDepth + 1)
    expect(await tool('file.read', file)).toMatchObject({ kind: 'read', data: {
      content: expect.stringContaining('<p>甲</p><p>乙</p><footer>丙</footer>') } })
    expect(await tool('file.patch', { ...file, expectedVersion: version, oldText: '丙', newText: '过期' }))
      .toMatchObject({ kind: 'error', code: 'version-conflict' })
    expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: changed.revision,
      actor: 'human', operationId: 'undo-multi-edit', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
    expect(await tool('file.read', file)).toMatchObject({ kind: 'read', data: {
      content: expect.stringContaining('<p>甲</p><p>甲</p><footer>乙</footer>') } })
  } finally { await host.tools.stop('agent'); await fs.rm(directory, { recursive: true, force: true }) }
})

it('pagination keeps the captured file version and rejects overwrite of intervening teacher edits', async () => {
  const { directory, host, project } = await fixture()
  try {
    const original = '.a{color:red}.b{color:blue}', human = '.a{color:tan}.b{color:cyan}'
    project.theme = { css: original }
    const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'pagination.h5lesson')
    const tool = await run(host, initial, directory)
    const first = await tool('file.read', { source: 'project', path: 'theme.css', limit: 14 })
    expect(first).toMatchObject({ kind: 'read', data: { content: original.slice(0, 14), nextOffset: 14 } })
    expect(await host.internalAPI.dispatch({ documentId: initial.documentId, epoch: initial.epoch, baseRevision: initial.revision,
      actor: 'human', operationId: 'teacher-theme', mutation: { type: 'command', command: captureComponentOperation(project,
        [{ type: 'project.theme.set', theme: { css: human } }]) } })).toMatchObject({ status: 'applied' })
    const tail = await tool('file.read', { source: 'project', path: 'theme.css', offset: 14 })
    // The second slice must not silently make the unread first slice a new baseline.
    expect(tail).toMatchObject({ kind: 'read', data: { content: original.slice(14) } })
    expect(await tool('file.write', { source: 'project', mode: 'replace', path: 'theme.css', content: original.replace('blue', 'green') }))
      .toMatchObject({ kind: 'read', data: { commit: 'not_committed', receipt: { status: 'conflict' } } })
    expect(course(await host.internalAPI.read(initial.documentId)).project.theme?.css).toBe(human)
  } finally { await host.tools.stop('agent'); await fs.rm(directory, { recursive: true, force: true }) }
})

it('Flow literal dollars and markerless rewrite preserve opaque interaction and manual attributes through undo save cold reopen', async () => {
  const { directory, host, project } = await fixture()
  try {
    const frame = { width: 280, height: 95, transform: [1, 0, 0, 1, 43, 27] as [number, number, number, number, number, number] }
    project.definitions[TEXT_DEFINITION.id] = TEXT_DEFINITION
    project.definitions.web = { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } }
    project.instances.paragraph = { id: 'paragraph', definitionId: TEXT_DEFINITION.id, data: textDataEdit('fixture', createTextComponentData('旧正文')).value, frame, style: { opacity: .8 } }
    project.instances.interaction = { id: 'interaction', definitionId: 'web', data: { html: '<button onclick="this.textContent=\'已点击\'">互动</button>' }, frame }
    appendRootContainers(project, { id: 'flow', kind: 'flow', title: '讲义', childIds: ['paragraph', 'interaction'] })
    const initial = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'flow.h5lesson')
    const tool = await run(host, initial, directory)
    const file = componentProjectFiles(project, course(initial).resources).find(value => value.binding?.kind === 'flow' && value.binding.format === 'markdown')!
    expect(file.content).toContain('cw-object-v1')
    await tool('file.read', { source: 'project', path: file.path })
    const markerless = file.content!.replace(/<!--[^]*?-->/g, '').replace('旧正文', '新正文，售价 $5，另一个售价 $10')
    const applied = await tool('file.write', { source: 'project', mode: 'replace', path: file.path, content: markerless })
    expect(applied).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    const current = await host.internalAPI.read(initial.documentId)
    const p = course(current).project
    expect(componentSurfaces(p).find(value => value.id === 'flow')?.childIds).toEqual(['paragraph', 'interaction'])
    expect(p.instances.paragraph).toMatchObject({ frame, style: { opacity: .8 }, data: { content: { inlines: [{ type: 'text', text: '新正文，售价 $5，另一个售价 $10' }] } } })
    expect(p.instances.interaction).toEqual(project.instances.interaction)
    expect(current.undoDepth).toBe(1)
    const history = async (type: 'undo' | 'redo') => {
      const snapshot = await host.internalAPI.read(initial.documentId)
      return host.internalAPI.dispatch({ documentId: snapshot.documentId, epoch: snapshot.epoch, baseRevision: snapshot.revision,
        actor: 'human', operationId: type, mutation: { type } })
    }
    expect(await history('undo')).toMatchObject({ status: 'applied' })
    expect(course(await host.internalAPI.read(initial.documentId)).project.instances.paragraph).toEqual(project.instances.paragraph)
    expect(await history('redo')).toMatchObject({ status: 'applied' })
    const filename = path.join(directory, 'saved.h5lesson')
    await host.internalAPI.save(initial.documentId, filename)
    const reopened = course(await new DocumentHostService(path.join(directory, 'cold')).internalAPI.open(filename))
    expect(reopened.project.instances.paragraph).toEqual(p.instances.paragraph)
    expect(reopened.project.instances.interaction).toEqual(project.instances.interaction)
  } finally { await host.tools.stop('agent'); await fs.rm(directory, { recursive: true, force: true }) }
})
