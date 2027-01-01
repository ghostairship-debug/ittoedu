// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { workbenchReferenceLibrary } from '../../src/main/workbench/referenceLibrary'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ThinExecutionEngine } from '../../src/main/workbench/execution/thin/ThinExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import type { AgentFileContext } from '../../src/core/tools/AgentFileTools'
import type { ModelProvider, ModelSelection } from '../../src/shared/workbench/modelProvider'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }) })
const selection: ModelSelection = { model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
  protocol: 'openai-chat', baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
  billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'unsupported', reasoning: 'unknown' } } }
async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'packaged-reference-')); roots.push(root)
  const workspace = path.join(root, 'workspace'), resources = path.join(root, 'package', 'resources')
  const library = path.join(resources, 'reference-library'), filename = path.join(library, 'creative-reference', 'README.md')
  await fs.mkdir(workspace); await fs.mkdir(path.dirname(filename), { recursive: true })
  await fs.writeFile(filename, 'Installed reference: keep the original read-only.')
  const outside = path.join(resources, 'not-reference.md'); await fs.writeFile(outside, 'This is not in the bundled reference grant.')
  const location = workbenchReferenceLibrary({ isPackaged: true, resourcesPath: resources, appPath: path.join(resources, 'app.asar') })
  const host = new DocumentHostService(path.join(root, 'journal'), {}, { readOnlyFileRoots: location.readOnlyRoots })
  return { root, workspace, resources, library, filename, outside, location, host }
}
async function run(h: Awaited<ReturnType<typeof fixture>>, permission: 'read-only' | 'full',
  steps: Array<{ name: string; input: Record<string, unknown> }>, workspaceRoot = h.workspace) {
  let turn = 0, readDescription: string | undefined
  const provider: ModelProvider = { async *stream(request) {
    readDescription ??= request.tools?.find(tool => tool.name === 'read')?.description
    const step = steps[turn++]
    const calls = step ? [{ id: `call-${turn}`, type: 'function' as const,
      function: { name: step.name, arguments: JSON.stringify(step.input) } }] : []
    yield { requestId: request.requestId, sequence: 1, type: 'response.completed', responseId: `response-${turn}`,
      actualModel: 'fixture', nativeResponse: {}, finishReason: calls.length ? 'tool_calls' : 'stop',
      toolCalls: calls.map(call => ({ id: call.id, name: call.function.name, argumentsText: call.function.arguments })),
      assistant: { role: 'assistant', content: calls.length ? '' : '已检查真实文件权限回执。', ...(calls.length ? { tool_calls: calls } : {}) } }
  } }
  const engine = new ThinExecutionEngine({ documents: h.host, gateway: h.host.tools, provider, runs: new ExecutionRunStore(path.join(h.root, 'runs')), events: new ExecutionEventStore({ directory: path.join(h.root, 'events') }) })
  const started = await engine.start({ conversationId: 'references', taskId: 'read-installed-library', instruction: '检查随包参考范围，不授予其他根',
    documents: [], workspaceRoot, permission, selection })
  return { ...await engine.wait(started.runId), readDescription }
}

it.each([['a😀b', 2, 'a', true], ['😀', 1, '😀', false], ['😀b', 1, '😀', true]] as const)(
  'observes whole characters in both summaries of %s at limit %i', async (text, limit, source, truncated) => {
    const h = await fixture()
    const filename = path.join(h.workspace, 'preview.md')
    await fs.writeFile(filename, text)
    const result = await h.host.agentFiles.execute({ runId: 'preview', workspaceRoot: h.workspace, permission: 'full' },
      'file.observe', { path: filename, limit }, 'compare')
    const summary = { source, truncated, total: text.length }
    expect(result.data).toMatchObject({ current: summary, disk: summary })
  })

it('protects the real location and ancestors of a per-run read-only junction even with full permission', async () => {
  const h = await fixture()
  const parent = path.join(h.workspace, 'prior'), real = path.join(parent, 'materials'), alias = path.join(h.root, 'alias')
  await fs.mkdir(real, { recursive: true })
  await fs.symlink(real, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const context: AgentFileContext = { runId: 'protected', workspaceRoot: h.workspace, permission: 'full', readOnlyRoots: [alias] }
  const filename = path.join(real, 'prior.md')
  await fs.writeFile(filename, 'keep')
  expect(await h.host.agentFiles.execute(context, 'file.observe', { path: filename }, 'observe'))
    .toMatchObject({ data: { choices: [] }, opened: { writable: false } })
  await expect(h.host.agentFiles.execute(context, 'file.write', { mode: 'create', path: path.join(real, 'new.md'), content: 'new' }, 'create'))
    .rejects.toThrow(/只读/)
  await expect(h.host.agentFiles.execute(context, 'file.rename', { path: parent, name: 'moved' }, 'move')).rejects.toThrow(/只读/)
  expect(await fs.readdir(real)).toEqual(['prior.md'])
})

it('uses the same narrow packaged root while a development Skill override grants no repository access', async () => {
  const h = await fixture()
  expect(h.location).toEqual({ referenceRoot: await fs.realpath(h.library), readOnlyRoots: [await fs.realpath(h.library)] })
  expect(workbenchReferenceLibrary({ isPackaged: false, resourcesPath: h.resources, appPath: h.workspace }))
    .toEqual({ referenceRoot: h.workspace, readOnlyRoots: [] })
  const invalidResources = path.join(h.root, 'invalid-resources'); await fs.mkdir(invalidResources)
  await fs.symlink(h.workspace, path.join(invalidResources, 'reference-library'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(workbenchReferenceLibrary({ isPackaged: true, resourcesPath: invalidResources, appPath: h.workspace }).readOnlyRoots).toEqual([])
  const missingResources = path.join(h.root, 'missing-resources'); await fs.mkdir(missingResources)
  expect(workbenchReferenceLibrary({ isPackaged: true, resourcesPath: missingResources, appPath: h.workspace }).readOnlyRoots).toEqual([])
})

it('reads the installed Skill reference through the current read tool and rejects its siblings', async () => {
  const h = await fixture()
  const skills = new BundledSkillService(bundledSkills, h.location)
  const guide = await skills.read({ skill: 'orchestrate-workflow', path: 'references/creative-reference.md', offset: 0, limit: 1000 })
  if (guide.status !== 'read') throw new Error(guide.status)
  const from = guide.content.match(/`([^`]+\/creative-reference\/README\.md)`/)?.[1]
  expect(from).toBe(h.filename.replaceAll('\\', '/'))
  const linked = path.join(h.library, 'alias'), sibling = path.join(h.resources, 'unrelated')
  await fs.mkdir(sibling)
  await fs.copyFile(h.outside, path.join(sibling, 'not-reference.md'))
  await fs.symlink(sibling, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const ended = await run(h, 'read-only', [
    { name: 'read', input: { from, start: 0 } },
    { name: 'read', input: { from: h.outside, start: 0 } },
    { name: 'read', input: { from: path.join(linked, 'not-reference.md'), start: 0 } },
  ])
  expect(ended.readDescription).toContain(from)
  expect(ended.tools[0]?.result).toMatchObject({ kind: 'read', data: { text: 'Installed reference: keep the original read-only.', dirty: false } })
  expect(ended.tools[1]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('授权工程目录') })
  expect(ended.tools[2]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('符号链接') })
  expect(await fs.readdir(h.workspace)).toEqual([])
})

it('ships the design comparison beside its index and reads its real bytes from the packaged reference root', async () => {
  const h = await fixture()
  const resource = 'creative-reference/design-choices.md'
  const source = await fs.readFile(path.resolve(resource), 'utf8')
  const packageConfig = await fs.readFile(path.resolve('electron-builder.yml'), 'utf8')
  const referenceFilter = packageConfig.split('to: reference-library')[1]?.split('  - from:')[0] ?? ''
  expect(referenceFilter.split(/\r?\n/).map(line => line.trim())).toContain('- ' + resource)
  const filename = path.join(h.library, resource)
  await fs.copyFile(path.resolve(resource), filename)
  const ended = await run(h, 'read-only', Array.from({ length: Math.ceil(source.length / 1600) }, (_, i) =>
    ({ name: 'read', input: { from: filename, start: i * 1600, end: (i + 1) * 1600 } })))
  expect(ended.tools.map(({ result }) => {
    expect(result).toMatchObject({ kind: 'read', data: { dirty: false } })
    return result?.kind === 'read' ? (result.data as { text: string }).text : ''
  }).join('')).toBe(source)
  expect(await fs.readdir(h.workspace)).toEqual([])
})

it('previews a bundled illustration through the same read tool without copying it into the project', async () => {
  const h = await fixture(), resource = 'creative-reference/samples/drawings/evidence.png'
  const from = path.join(h.library, resource)
  await fs.mkdir(path.dirname(from), { recursive: true })
  await fs.copyFile(path.resolve(resource), from)
  const ended = await run(h, 'read-only', [{ name: 'read', input: { from } }])
  expect(ended.tools[0]?.result).toMatchObject({ kind: 'read', data: { width: expect.any(Number), height: expect.any(Number) } })
  expect(await fs.readdir(h.workspace)).toEqual([])
})

it('the actual Engine cannot patch a reference alias at full permission even with an overlapping workspace, but ordinary user writes still work', async () => {
  const h = await fixture(), alias = path.join(h.workspace, 'reference-alias')
  await fs.symlink(h.library, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const to = path.join(h.workspace, 'user-note.txt')
  const changes = [{ old: 'Installed reference', text: 'Overwritten' }]
  const ended = await run(h, 'full', [
    { name: 'produce', input: { action: 'create', to } },
    { name: 'patch', input: { to: path.join(alias, 'creative-reference', 'README.md'), changes } },
    { name: 'patch', input: { to: h.filename, changes } },
    { name: 'write', input: { to, text: 'Explicit ordinary user write', done: true } },
  ], h.root)
  expect(ended.tools[1]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('符号链接') })
  expect(ended.tools[2]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('只读') })
  expect(ended.tools[3]?.result).toMatchObject({ kind: 'read' })
  expect(await fs.readFile(h.filename, 'utf8')).toBe('Installed reference: keep the original read-only.')
  expect(await fs.readFile(path.join(h.workspace, 'user-note.txt'), 'utf8')).toBe('Explicit ordinary user write')
})

it('the sole file owner combines immutable reference roots with current assembly and read-only history without following escaping aliases', async () => {
  const h = await fixture(), runs = new ExecutionRunStore(path.join(h.root, 'assembly-runs'))
  const current = await runs.assemblyDirectory('current'), prior = await runs.assemblyDirectory('prior')
  const recovery = path.join(prior, 'source.md'); await fs.writeFile(recovery, 'Prior continuation source')
  const context: AgentFileContext = { runId: 'current', workspaceRoot: h.workspace, permission: 'workspace',
    assemblyRoot: current, readOnlyRoots: [prior] }
  expect((await h.host.agentFiles.execute(context, 'file.read', { path: h.filename }, 'reference-read')).data)
    .toMatchObject({ text: 'Installed reference: keep the original read-only.' })
  expect((await h.host.agentFiles.execute(context, 'file.read', { path: recovery }, 'prior-read')).data)
    .toMatchObject({ text: 'Prior continuation source' })
  expect((await h.host.agentFiles.execute(context, 'file.write', { mode: 'create', path: path.join(current, 'assembled.txt'), content: 'Mechanical' }, 'assembly-write')).data)
    .toMatchObject({ saved: true, purpose: 'assembly' })
  const patch = { path: h.filename, oldText: 'Installed reference', newText: 'Overwritten' }
  const scope = await h.host.agentFiles.preflightMutation(context, 'file.patch', patch)
  expect(scope.outside).toBe(true)
  await expect(h.host.agentFiles.execute({ ...context, permission: 'full', approvedOutsidePaths: scope.paths }, 'file.patch', patch, 'approved-still-immutable'))
    .rejects.toThrow()
  await expect(h.host.agentFiles.execute({ ...context, permission: 'full' }, 'file.write',
    { mode: 'replace', path: recovery, content: 'Must preserve history' }, 'old-write')).rejects.toThrow()
  const escape = path.join(h.library, 'outside-alias')
  await fs.symlink(h.resources, escape, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(h.host.agentFiles.execute({ ...context, permission: 'read-only' }, 'file.read', { path: path.join(escape, 'not-reference.md') }, 'escaped-read')).rejects.toThrow()
  expect(await fs.readFile(recovery, 'utf8')).toBe('Prior continuation source')
})

it('the actual Engine and prepared-course creation cannot bypass reference immutability, while exact outside-directory approval still creates ordinary files', async () => {
  const h = await fixture(), alias = path.join(h.workspace, 'reference-alias')
  await fs.symlink(h.library, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const to = path.join(h.workspace, 'draft.txt')
  const ended = await run(h, 'full', [
    { name: 'produce', input: { action: 'create', to } },
    { name: 'write', input: { to: path.join(alias, 'creative-reference', 'forbidden.txt'), text: '不可写入' } },
    { name: 'write', input: { to: path.join(h.library, 'creative-reference', 'forbidden.txt'), text: '不可写入' } },
  ], h.root)
  expect(ended.tools[1]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('符号链接') })
  expect(ended.tools[2]?.result).toMatchObject({ kind: 'error', message: expect.stringContaining('只读') })
  const context: AgentFileContext = { runId: 'create-guard', workspaceRoot: h.workspace, permission: 'workspace',
    approvedOutsideDirectory: await fs.realpath(h.resources) }
  await expect(h.host.agentFiles.createPreparedCourse({ ...context, permission: 'full' },
    { path: path.join(alias, 'creative-reference'), name: 'forbidden.glx', bytes: await fs.readFile('creative-reference/samples/自然馆原稿.glx') }, 'prepared-denied')).rejects.toThrow()
  await h.host.agentFiles.execute(context, 'file.create',
    { path: h.resources, name: 'ordinary-parent-note.txt', kind: 'text' }, 'approved-create')
  expect(await fs.readFile(path.join(h.resources, 'ordinary-parent-note.txt'), 'utf8')).toBe('')
  expect(await fs.readdir(path.dirname(h.filename))).toEqual(['README.md'])
})

it('destructive directory sources cannot contain protected references, but copying a read-only source into its ordinary parent remains allowed', async () => {
  const h = await fixture(), alias = path.join(h.workspace, 'resources-alias')
  await fs.symlink(h.resources, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const context: AgentFileContext = { runId: 'directory-guard', workspaceRoot: h.root, permission: 'full' }
  await expect(h.host.agentFiles.execute(context, 'file.rename', { path: alias, name: 'renamed-resources' }, 'rename-parent')).rejects.toThrow()
  await expect(h.host.agentFiles.execute(context, 'file.move', { sources: [h.resources], destination: h.workspace }, 'move-parent')).rejects.toThrow()
  await expect(h.host.agentFiles.execute(context, 'file.trash', { paths: [h.resources] }, 'trash-parent')).rejects.toThrow()
  const copied = await h.host.agentFiles.execute(context, 'file.copy',
    { sources: [h.filename], destination: h.resources, sourceVersion: 'disk' }, 'copy-reference-out')
  expect(copied.data).toMatchObject({ operation: { status: 'success' } })
  expect(await fs.readFile(path.join(h.resources, 'README.md'), 'utf8')).toBe('Installed reference: keep the original read-only.')
  expect(await fs.readFile(h.filename, 'utf8')).toBe('Installed reference: keep the original read-only.')
})
