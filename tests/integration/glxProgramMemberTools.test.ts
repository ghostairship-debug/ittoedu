// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { HTML_PROGRAM_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { planProgramAdoption } from '../../src/core/course/embeddedProgram'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import type { DocumentModel } from '../../src/shared/workbench/document'

const driver = new CourseV10Driver()
const vote = (n: number) => 'const finish = ' + n + '; document.querySelector("output").textContent = finish + " 票胜出"'
const entry = '入口.html', script = '规则/vote.js'
const html = '<output></output><script src="规则/vote.js"></script>'

async function programCourse() {
  const sources = new Map([[entry, html], [script, vote(3)]])
  const source = await readVersionProgramFiles({ paths: [...sources.keys()], async read(path) {
    return Buffer.from(sources.get(path)!)
  } }, entry)
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const instance = project.instances.vote = { id: 'vote', name: '路线投票', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  project.instances[project.rootIds[0]].childIds = [instance.id]
  const model: DocumentModel = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const prepared = await prepareWorkspaceProgram({ ...source, instance, assetVersions: {} })
  const plan = planProgramAdoption(model, instance, { source: { ...prepared, version: source.version, paths: source.paths,
    original: captureProgramOriginal(entry, source.entryBytes, source.siblingFiles) } })
  const adopted = driver.apply(model, captureComponentOperation(project, plan.edits))
  if (adopted.kind !== 'course-v10') throw new Error('Expected GLX')
  const { instances, rootIds } = adopted.project
  // A second copy initially shares the very same stored source bytes.
  instances.copy = { ...instances.vote, id: 'copy', name: '对照稿' }
  instances.linked = { ...instances.vote, id: 'linked', name: '外部稿', authoring: { ...instances.vote.authoring,
    programLink: { path: entry, paths: [script], mode: 'live', version: source.version, adopted: instances.vote.authoring!.programOriginal!.adopted! } } }
  instances[rootIds[0]].childIds!.push('copy', 'linked')
  return driver.serialize(adopted)
}

function display(markup: string) {
  const output = { textContent: '' }
  runInNewContext(/<script[^>]*>([\s\S]*?)<\/script>/.exec(markup)![1], { document: { querySelector: () => output } })
  return output.textContent
}

it('edits a nested script through its GLX virtual path, protects a newer revision and undoes the original and the running page together', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-member-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, '投票.glx')
  await writeFile(filename, await programCourse())
  const host = new DocumentHostService(join(root, 'journal'))
  const { documentId, epoch } = await host.open(filename)
  for (const runId of ['editor', 'review']) {
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    onTestFinished(() => host.tools.stop(runId))
  }
  let index = 0
  const execute = (name: string, input: Record<string, unknown>, runId = 'editor') =>
    host.tools.execute(runId, 'member-' + ++index, { name, input })
  const read = async (name: string, input: Record<string, unknown>, runId?: string) => {
    const result = await execute(name, input, runId)
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return result.data as { files: { path: string; name?: string; type: string }[]; type: string; content: string; commit: string
      programOriginal: { directory: string; entry: string; files: string[] } }
  }
  const { files } = await read('project.list', {})
  const page = files.find(file => file.name === '路线投票' && file.type === 'html')!.path
  const copy = files.find(file => file.name === '对照稿' && file.type === 'html')!.path
  const linked = files.find(file => file.name === '外部稿' && file.type === 'html')!.path
  expect((await read('project.read', { path: linked })).programOriginal).toMatchObject({ note: expect.stringContaining('工作空间来源') })
  expect(files.filter(file => file.path.endsWith('.program/' + script))).toHaveLength(2)
  const { programOriginal } = await read('project.read', { path: page })
  expect(programOriginal.entry).toBe(entry)
  expect(programOriginal.files).toContain(script)
  const path = programOriginal.directory + script
  expect(files).toContainEqual(expect.objectContaining({ path, type: 'source' }))
  expect(await read('project.read', { path })).toMatchObject({ type: 'source', programMember: { path: script }, content: vote(3) })
  await read('project.read', { path }, 'review')
  const before = await host.internalAPI.read(documentId)
  const applied = await read('project.apply', { path, edits: [{ old: 'finish = 3', new: 'finish = 5' }] })
  expect(applied.commit).toBe('committed')
  const stale = await execute('project.apply', { path, content: vote(9) }, 'review')
  expect(stale.kind === 'error' || stale.kind === 'read' && (stale.data as { commit: string }).commit === 'not_committed').toBe(true)
  const after = await host.internalAPI.read(documentId)
  expect(after.undoDepth).toBe(before.undoDepth + 1)
  expect((await read('project.read', { path })).content).toBe(vote(5))
  expect((await read('project.read', { path: programOriginal.directory + entry })).content).toBe(html)
  expect(display((await read('project.read', { path: page })).content)).toBe('5 票胜出')
  expect(display((await read('project.read', { path: copy })).content)).toBe('3 票胜出')
  expect(await host.internalAPI.dispatch({ documentId, epoch, actor: 'human', baseRevision: after.revision,
    operationId: 'undo', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect((await read('project.read', { path })).content).toBe(vote(3))
  expect(display((await read('project.read', { path: page })).content)).toBe('3 票胜出')
  expect((await read('project.apply', { path, content: vote(4) })).commit).toBe('committed')
  expect(display((await read('project.read', { path: page })).content)).toBe('4 票胜出')
}, 20000)
