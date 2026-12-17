// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

it('links an explicitly read HTML program to saved files, refreshes its module, pauses and releases the link in the draft', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-source-tool-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const frame = { width: 650, height: 400, transform: [1, 0, 0, 1, 60, 40] as [number, number, number, number, number, number] }
  project.instances.panel = { id: 'panel', definitionId: HTML_PROGRAM_DEFINITION.id, name: '投票', frame, data: { html: '<p>初稿</p>' } }
  project.instances[project.rootIds[0]].childIds = ['panel']
  const filename = join(root, '投票.glx')
  await writeFile(filename, new CourseV10Driver().serialize({ kind: 'course-v10', project,
    resources: { assets: {}, components: {} } }))
  const stage = join(root, 'assembly')
  const entry = '路线/入口.html', script = join(root, '路线', '票数.js')
  await Promise.all([mkdir(join(root, '路线')), mkdir(stage)])
  const html = '<!doctype html><html><body><p id="threshold">请投票</p><script type="module" src="票数.js"></script></body></html>'
  const moduleText = (n: number) => 'document.getElementById("threshold").textContent="胜出线 ' + n + '"'
  await Promise.all([writeFile(join(root, entry), html), writeFile(script, moduleText(3)),
    writeFile(join(root, '临时输入.html'), html.replace('票数.js', 'assembly/data.js')),
    writeFile(join(stage, 'data.js'), moduleText(7))])
  const host = new DocumentHostService(join(root, 'journal'))
  const { documentId, revision } = await host.open(filename)
  const runId = 'adopt'
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root, assemblyRoot: stage } })
  onTestFinished(() => host.tools.stop(runId))
  let i = 0
  const execute = (name: string, input: Record<string, unknown>) => host.tools.execute(runId, 'step-' + ++i, { name, input })
  const read = async (name: string, input: Record<string, unknown>) => {
    const answer = await execute(name, input)
    if (answer.kind !== 'read') throw new Error(JSON.stringify(answer))
    return answer.data as { files: { path: string }[]; content: string; workspaceLink?: { mode: string; path: string }; commit?: string }
  }
  const listed = await read('project.list', {})
  const path = listed.files.find(file => file.path.endsWith('.content.html'))!.path
  const use = { action: 'link', path: entry, mode: 'live' }
  const inspect = () => read('project.read', { path })
  const apply = async (workspaceLink: object) => {
    const result = await read('project.apply', { path, workspaceLink })
    expect(result.commit).toBe('committed')
    return inspect()
  }
  const panel = async () => {
    const snapshot = await host.internalAPI.read(documentId)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Expected GLX')
    return snapshot.model.project.instances.panel
  }
  expect((await execute('project.apply', { path, workspaceLink: use })).kind).toBe('error')
  expect((await inspect()).content).toContain('初稿')
  const temporary = await execute('project.apply', { path, workspaceLink: { ...use, path: '临时输入.html' } })
  expect(temporary.kind).toBe('error')
  expect((await host.internalAPI.read(documentId)).revision).toBe(revision)
  await inspect()
  expect((await apply(use)).workspaceLink).toMatchObject({ path: entry, mode: 'live', locallyEdited: false })
  const linked = await panel()
  expect(linked.frame).toEqual(frame)
  expect(linked.authoring?.programLink?.paths).toContain('路线/票数.js')
  expect(JSON.stringify(linked.data)).toContain('胜出线 3')
  expect((await apply({ action: 'pause' })).workspaceLink?.mode).toBe('manual')
  await writeFile(script, moduleText(5))
  expect((await apply({ action: 'refresh' })).workspaceLink).toMatchObject({ mode: 'manual', path: entry })
  const refreshed = await panel()
  expect(JSON.stringify(refreshed.data)).toContain('胜出线 5')
  expect((await apply({ action: 'unlink' })).workspaceLink).toBeUndefined()
  expect((await panel()).data).toEqual(refreshed.data)
  const disk = new CourseV10Driver().load(await readFile(filename))
  expect(disk.kind === 'course-v10' && disk.project.instances.panel.data).toEqual({ html: '<p>初稿</p>' })
  expect(await readFile(script, 'utf8')).toBe(moduleText(5))
})
