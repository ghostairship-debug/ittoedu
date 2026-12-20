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
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService'
import { HostJobService } from '../../src/main/workbench/jobs/HostJobService'
import { ImageGenerationService } from '../../src/main/workbench/images/ImageGenerationService'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { programEditNeedsReview } from '../../src/main/workbench/execution/existingDelivery'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import type { DocumentModel } from '../../src/shared/workbench/document'

const driver = new CourseV10Driver()
const vote = (n: number) => 'const finish = ' + n + '; document.querySelector("output").textContent = finish + " 票胜出"'
const entry = '入口.html', script = '规则/vote.js'
const html = '<output></output><script src="规则/vote.js"></script>'

async function programCourse(rootEntry?: string) {
  const main = rootEntry ?? entry
  const sources = new Map([[main, html], [script, vote(3)]])
  if (rootEntry) {
    sources.set(main, '<img src="logo.svg">' + html)
    sources.set('logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>')
  }
  const source = await readVersionProgramFiles({ paths: [...sources.keys()], async read(path) {
    return Buffer.from(sources.get(path)!)
  } }, main)
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  const instance = project.instances.vote = { id: 'vote', name: '路线投票', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' } }
  if (rootEntry) {
    project.rootIds.push(instance.id)
    project.entry = { rootInstanceId: instance.id }
  } else project.instances[project.rootIds[0]].childIds = [instance.id]
  const model: DocumentModel = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const prepared = await prepareWorkspaceProgram({ ...source, instance, assetVersions: {} })
  const plan = planProgramAdoption(model, instance, { source: { ...prepared, version: source.version, paths: source.paths,
    original: captureProgramOriginal(main, source.entryBytes, source.siblingFiles) } })
  const adopted = driver.apply(model, captureComponentOperation(project, plan.edits))
  if (adopted.kind !== 'course-v10') throw new Error('Expected GLX')
  const { instances, rootIds } = adopted.project
  // A second copy initially shares the very same stored source bytes.
  instances.copy = { ...instances.vote, id: 'copy', name: '对照稿' }
  instances.linked = { ...instances.vote, id: 'linked', name: '外部稿', authoring: { ...instances.vote.authoring,
    programLink: { path: main, paths: [script], mode: 'live', version: source.version, adopted: instances.vote.authoring!.programOriginal!.adopted! } } }
  instances[rootIds[0]].childIds!.push('copy', 'linked')
  return driver.serialize(adopted)
}

function display(markup: string) {
  const output = { textContent: '' }
  runInNewContext(/<script[^>]*>([\s\S]*?)<\/script>/.exec(markup)![1], { document: { querySelector: () => output } })
  return output.textContent
}

it('keeps original HTML diagnostics across authoring wrapper removal and only requests review for actionable issues', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-diagnostics-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, '投票.glx')
  await writeFile(filename, await programCourse())
  const host = new DocumentHostService(join(root, 'journal'))
  const { documentId } = await host.open(filename)
  await host.tools.beginRun({ runId: 'editor', actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  onTestFinished(() => host.tools.stop('editor'))
  const listed = await host.tools.execute('editor', 'list', { name: 'project.list', input: {} })
  if (listed.kind !== 'read') throw new Error('Expected the project directory')
  const { files } = listed.data as { files: { name: string; path: string; type: string }[] }
  const page = files.find(file => file.name === '路线投票' && file.type === 'html')!.path
  const path = page.replace(/\.content\.html$/, '.program/' + entry)
  const wrapped = patchHtmlAuthoringRecords(html + '<script>document.body.innerHTML = markup</script>', {})
  const apply = async (callId: string, content: string, review: boolean) => {
    await host.tools.execute('editor', 'read-' + callId, { name: 'project.read', input: { path } })
    const call = { name: 'project.apply', input: { path, content } }
    const result = await host.tools.execute('editor', callId, call)
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    expect(programEditNeedsReview({ callId, providerCallId: callId, requestId: callId, state: 'returned', call, result })).toBe(review)
    if (result.kind !== 'read') throw new Error('Expected an edit receipt')
    return (result.data as { diagnostics: { code: string; level: string; reference?: string }[] }).diagnostics
  }
  const dynamic = await apply('dynamic', wrapped, false)
  expect(dynamic).toContainEqual(expect.objectContaining({ level: 'warning', code: 'unsupported-dynamic-url-sink' }))
  expect(dynamic.filter(item => item.code === 'dynamic-html-preserved')).toHaveLength(1)
  for (const [level, code, reference] of [
    ['warning', 'remote-media-preserved', 'https://example.test/logo.png'],
    ['error', 'remote-https-required', 'http://example.test/logo.png'],
  ]) {
    expect(await apply(code, wrapped + '<img src="' + reference + '">', true))
      .toContainEqual(expect.objectContaining({ level, code, reference }))
  }
  expect(await apply('encoding', '<meta charset="unknown-encoding">' + html, true))
    .toContainEqual(expect.objectContaining({ level: 'warning', code: 'program-original' }))
}, 20000)

it.for(['edits', 'content'] as const)('merges disjoint %s to the same original JS member and flags a later overlap', { timeout: 20000 }, async (mode, { onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-js-coedit-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, '投票.glx')
  await writeFile(filename, await programCourse())
  const host = new DocumentHostService(join(root, 'journal'))
  const { documentId } = await host.open(filename)
  for (const actor of ['human', 'agent'] as const) {
    await host.tools.beginRun({ runId: actor, actor, documents: [{ documentId, writable: [{ kind: 'document' }] }] })
    onTestFinished(() => host.tools.stop(actor))
  }
  let seq = 0
  const run = (actor: string, name: string, input: Record<string, unknown>) =>
    host.tools.execute(actor, 'call-' + ++seq, { name, input })
  const read = async (path: string) => {
    const result = await run('agent', 'project.read', { path })
    if (result.kind !== 'read') throw new Error(JSON.stringify(result))
    return (result.data as { content: string }).content
  }
  const listed = await run('agent', 'project.list', {})
  if (listed.kind !== 'read') throw new Error('Expected the project directory')
  const files = (listed.data as { files: { name: string; path: string; type: string }[] }).files
  const page = files.find(file => file.name === '路线投票' && file.type === 'html')!.path
  const path = page.replace(/\.content\.html$/, '.program/' + script)
  expect(await read(path)).toBe(vote(3))
  expect(await run('human', 'project.apply', { path, content: vote(4) })).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  const applied = await run('agent', 'project.apply', mode === 'content'
    ? { path, content: vote(3).replace('票胜出', '票当选') } : { path, edits: [{ old: '票胜出', new: '票当选' }] })
  expect(applied, JSON.stringify(applied)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  // No new project.read. The next write is based on the author's last
  // acknowledged words, which do not include the other actor's vote.
  const next = await run('agent', 'project.apply', mode === 'content'
    ? { path, content: vote(3).replace('票胜出', '票入选') } : { path, edits: [{ old: '票当选', new: '票入选' }] })
  expect(next, JSON.stringify(next)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  expect(display(await read(page))).toBe('4 票入选')
  expect(await read(path)).toBe(vote(4).replace('票胜出', '票入选'))
  expect(await run('human', 'project.read', { path })).toMatchObject({ kind: 'read' })
  expect(await run('human', 'project.apply', { path, edits: [{ old: 'finish = 4', new: 'finish = 40' }] }))
    .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
  const conflict = await run('agent', 'project.apply', mode === 'content'
    ? { path, content: vote(6).replace('票胜出', '票入选') } : { path, edits: [{ old: 'finish = 4', new: 'finish = 6' }] })
  expect(conflict).toMatchObject(mode === 'content' ? { kind: 'error', code: 'program-member-changed' }
    : { kind: 'error', code: 'target-conflict', message: expect.stringContaining('finish = 40') })
  expect(display(await read(page))).toBe('40 票入选')
  // An ordinary dynamic resource warning must not claim that author source
  // was lost. Delivery uses these codes to decide whether repair is needed.
  const before = await read(path)
  const dynamic = await run('agent', 'project.apply', { path, edits: [{
    old: before, new: before + '; if (false) document.querySelector("img").src = sourceUrl'
  }] })
  expect(dynamic, JSON.stringify(dynamic)).toMatchObject({ kind: 'read', data: { commit: 'committed',
    diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'unsupported-dynamic-url-sink' })]) } })
})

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

  const main = programOriginal.directory + entry
  const module = '规则/cap.js'
  await read('project.read', { path: main })
  const split = { path: main, edits: [{ old: '<script src="规则/vote.js"></script>',
    new: '<script type="module">import { cap } from "./规则/cap.js";document.querySelector("output").textContent=cap</script>' }] }
  const prior = await host.internalAPI.read(documentId)
  expect(await execute('project.apply', { ...split, newFiles: { [script]: 'export const cap=1' } })).toMatchObject({ kind: 'error' })
  expect((await read('project.apply', { ...split, newFiles: { [module]: 'export const cap=4' } })).commit).toBe('committed')
  const together = await host.internalAPI.read(documentId)
  expect(together.undoDepth).toBe(prior.undoDepth + 1)
  expect((await read('project.read', { path: programOriginal.directory + module })).content).toBe('export const cap=4')
  expect((await read('project.read', { path: main })).content).toContain(split.edits[0].new)
  expect(await host.internalAPI.dispatch({ documentId, epoch, actor: 'human', baseRevision: together.revision,
    operationId: 'undo-split', mutation: { type: 'undo' } })).toMatchObject({ status: 'applied' })
  expect((await read('project.read', { path: main })).content).toBe(html)
  expect((await read('project.list', {})).files.some(f => f.path === programOriginal.directory + module)).toBe(false)
}, 20000)

it('uses the selected compute output for a single program member, preserving edits elsewhere and rejecting a stale target', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-program-artifact-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const filename = join(root, '投票.glx')
  const memberEntry = 'entry.html'
  await writeFile(filename, await programCourse(memberEntry))
  const host = new DocumentHostService(join(root, 'journal'))
  const { documentId } = await host.open(filename)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="9"/></svg>'
  const received: { name: string; content: string }[][] = []
  const compute = new ComputeJobService({ directory: join(root, 'compute'), backend: {
    kind: 'native-python', availability: async () => ({ available: true }),
    start: async request => {
      received.push((request.inputs ?? []).map(({ name, bytes }) => ({ name, content: new TextDecoder().decode(bytes) })))
      return { cancel: async () => true, done: Promise.resolve({
        exitCode: 0, stdout: '', stderr: '', truncated: false, cancelled: false,
        outputs: [{ name: 'next.js', bytes: Buffer.from(vote(7)) },
          { name: 'caption.js', bytes: Buffer.from(vote(3).replace('票胜出', '票当选')) }, { name: memberEntry, bytes: Buffer.from('unrelated') },
          { name: 'bad.bin', bytes: new Uint8Array([0xff]) }, { name: 'new-logo.svg', bytes: Buffer.from(svg) }],
      }) }
    },
  } })
  const images = new ImageGenerationService({ directory: join(root, 'images'), provider: { generate: async () => { throw Error('unused') } } })
  host.tools.configureHostServices({ compute, jobs: new HostJobService({ compute, images }) })
  for (const runId of ['editor', 'review']) {
    await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
      fileAccess: { permission: 'workspace', workspaceRoot: root } })
    onTestFinished(() => host.tools.stop(runId))
  }
  const project = await host.tools.issueTarget('editor', documentId, { kind: 'document' })
  let serial = 0
  const run = (name: string, input: Record<string, unknown>, runId = 'editor') =>
    host.tools.execute(runId, 'call-' + ++serial, { name, input })
  const call = async (name: string, input: Record<string, unknown>, runId?: string) => {
    const result = await run(name, input, runId)
    if (result.kind !== 'read') throw Error(JSON.stringify(result))
    return result.data as { files: { path: string; name?: string }[]; content: string; commit: string;
      revision: number; job: string; inputs: { name: string }[]; snapshot: { artifacts: { name: string; source: string }[] } }
  }
  const { files } = await call('project.list', { project })
  const page = files.find(file => file.name === '路线投票' && file.path.endsWith('.content.html'))!.path
  // Inspect just the requested script. Reading the entire running HTML would
  // deliberately make its contents a generation dependency.
  const directory = page.slice(0, -'.content.html'.length) + '.program/'
  const path = directory + script, main = directory + memberEntry
  await call('project.read', { project, path })
  const { job } = await call('compute.run', { project, code: 'controlled', projectSources: [path] })
  const { snapshot } = await call('job.wait', { job, milliseconds: 30000 })
  expect(received[0]).toEqual([{ name: script, content: vote(3) }])
  const { model } = await host.internalAPI.read(documentId)
  if (model.kind !== 'course-v10') throw Error('Expected the saved project')
  const member = { projectId: model.project.id, instanceId: 'vote', name: script }
  expect(snapshot).not.toHaveProperty('members')
  expect(await compute.readProgramInput('editor', job, member)).toBe(vote(3))
  expect(await compute.readProgramInput('editor', job, { ...member, instanceId: 'copy' })).toBeUndefined()
  expect(await compute.readProgramInput('editor', job, { ...member, projectId: 'other' })).toBeUndefined()
  const from = snapshot.artifacts.find(art => art.name === 'next.js')!.source
  const bad = snapshot.artifacts.find(art => art.name === 'bad.bin')!.source
  expect(await run('project.apply', { project, path, from: bad })).toMatchObject({ kind: 'error', code: 'file-text-required' })
  const title = '<h1>新标题</h1><img src="logo.svg">' + html
  await call('project.read', { path: main }, 'review')
  expect((await call('project.apply', { path: main, content: title }, 'review')).commit).toBe('committed')
  expect((await call('project.apply', { project, path, from, finish: true })).commit).toBe('committed')
  expect((await call('project.read', { project, path: main })).content).toBe(title)
  expect(display((await call('project.read', { project, path: page })).content)).toBe('7 票胜出')
  const logo = directory + 'logo.svg'
  await call('project.read', { project, path: logo })
  const source = snapshot.artifacts.find(art => art.name === 'new-logo.svg')!.source
  expect((await call('project.apply', { project, path: logo, from: source })).commit).toBe('committed')
  expect((await call('project.read', { project, path: logo })).content).toBe(svg)
  await call('project.read', { project, path })
  await call('project.read', { path }, 'review')
  expect((await call('project.apply', { path, content: vote(8) }, 'review')).commit).toBe('committed')
  const stale = await run('project.apply', { project, path, from })
  expect(stale.kind === 'error' || stale.kind === 'read' && (stale.data as { commit: string }).commit === 'not_committed').toBe(true)
  expect((await call('project.read', { project, path })).content).toBe(vote(8))
  // Even after reading both current files, the old output is still based on
  // the 3-vote script. A refreshed observation cannot upgrade that result.
  await call('project.read', { project, path: page })
  expect(await run('project.apply', { project, path, from })).toMatchObject({ kind: 'error', code: 'program-member-changed' })
  expect((await call('project.read', { project, path })).content).toBe(vote(8))

  // The public entry and the current page are projections. A same-named
  // program member must still carry the actual relative script reference.
  const projectSources = ['entry.html', page, main]
  const { revision } = await host.internalAPI.read(documentId)
  const texts: string[] = []
  for (const path of projectSources) {
    const read = await call('project.read', { project, path })
    expect(read.revision).toBe(revision)
    texts.push(read.content)
  }
  expect(display(texts[0])).toBe('8 票胜出')
  expect(display(texts[1])).toBe('8 票胜出')
  expect(texts[2]).toBe(title)
  const next = await call('compute.run', { project, code: 'inspect', projectSources })
  await call('job.wait', { job: next.job, milliseconds: 30000 })
  const names = next.inputs.map(input => input.name)
  expect(names).toEqual([expect.stringMatching(/\/entry\.html$/), page, memberEntry])
  expect(received[1]).toEqual(names.map((name, index) => ({ name, content: texts[index] })))

  // Resuming authorizes the completed output, not a rebase onto a fresh observation.
  await host.tools.stop('editor')
  const resumed = 'resumed'
  await host.tools.beginRun({ runId: resumed, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }],
    fileAccess: { permission: 'workspace', workspaceRoot: root } })
  onTestFinished(() => host.tools.stop(resumed))
  host.tools.authorizeContinuationReads(resumed, ['editor'])
  const target = await host.tools.issueTarget(resumed, documentId, { kind: 'document' })
  expect((await call('project.read', { project: target, path }, resumed)).content).toBe(vote(8))
  const before = await host.internalAPI.read(documentId)
  const applied = await run('project.apply', { project: target, path, from }, resumed)
  const after = await host.internalAPI.read(documentId)
  const actual = (await call('project.read', { project: target, path }, resumed)).content
  expect(actual).toBe(vote(8))
  expect(applied).toMatchObject({ kind: 'error', code: 'program-member-changed' })
  expect(after).toMatchObject({ revision: before.revision, undoDepth: before.undoDepth })
  const caption = snapshot.artifacts.find(art => art.name === 'caption.js')!.source
  expect((await call('project.apply', { project: target, path, from: caption }, resumed)).commit).toBe('committed')
  expect((await call('project.read', { project: target, path }, resumed)).content).toBe(vote(8).replace('票胜出', '票当选'))
  expect((await host.internalAPI.read(documentId)).undoDepth).toBe(before.undoDepth + 1)
  expect(received).toHaveLength(2)
}, 60000)
