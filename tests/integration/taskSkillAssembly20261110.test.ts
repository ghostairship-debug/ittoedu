// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { NativeTaskRunner } from '../../src/main/workbench/delegation/NativeTaskRunner'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { ScopedSkillService } from '../../src/main/workbench/skills/ScopedSkillService'
import bundledSkills from '../../src/shared/generated/bundledSkills.json'
import type { ModelChatMessage, ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'
import type { ExecutionStart } from '../../src/shared/workbench/execution'
import type { SkillReadResult, SkillServicePort } from '../../src/shared/workbench/toolPorts'
import { setRootContainers } from '../helpers/glxWorkFixture'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks() })
const selection: ModelSelection = { model: 'task-skill-fixture', connection: { id: 'fixture', revision: 1,
  provider: 'fixture', protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture-account',
  auth: { kind: 'api-key', credentialRef: 'unused' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' } } }
const skillMessages = (messages: readonly ModelChatMessage[]) => messages.filter(message => typeof message.content === 'string'
  && message.content.startsWith('本任务明确指定的 Skill（'))
const skillEntry = (message: ModelChatMessage) => JSON.parse(String(message.content).slice(String(message.content).indexOf('\n') + 1)) as {
  skill: string; result: { kind: 'read'; data: Extract<SkillReadResult, { status: 'read' }> } | { kind: 'error'; code: string; message: string }
}

async function fixture(options: { holdParent?: boolean; skills?: SkillServicePort | ((directory: string) => Promise<SkillServicePort>) } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'task-skill-assembly-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  const skills = typeof options.skills === 'function' ? await options.skills(directory) : options.skills ?? new BundledSkillService(bundledSkills)
  host.tools.configureHostServices({ skills })
  const project = createBlankCourseProjectV10('Explicit task methods')
  setRootContainers(project, ['page-a', 'page-b'].map(id => ({ id, kind: 'slide' as const, title: id,
    designSize: { width: 1280, height: 720 }, childIds: [] })))
  const session = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, 'methods.glx')
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), sending = new Promise<void>(resolve => { entered = resolve })
  const requests: ModelRequest[] = []
  const provider: ModelProvider = { async *stream(request) {
    const index = requests.length; requests.push(structuredClone(request))
    if (options.holdParent && index === 0) { entered(); await gate }
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: `fixture-${index}`,
      actualModel: 'fixture', nativeResponse: {}, finishReason: 'stop', toolCalls: [],
      assistant: { role: 'assistant', content: '已说明本次任务的实际资料与范围。' } }
  } }
  const compiler = new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments') } },
    serializePayload: serializeModelPayload })
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    initialCompiler: compiler, runs: new ExecutionRunStore(path.join(directory, 'runs')),
    events: new ExecutionEventStore({ directory: path.join(directory, 'events') }) })
  cleanups.push(async () => { release(); await engine.shutdown() })
  const input = (id: string, extra: Partial<ExecutionStart> = {}): ExecutionStart => ({
    conversationId: id, taskId: id, instruction: '说明当前明确提供的方法与范围。', selection, documents: [],
    permission: 'workspace', workspaceRoot: directory, ...extra })
  return { directory, host, skills, session, engine, requests, input, release, sending }
}

it('assembles the explicitly selected root and exact provenance into each real Native first request without rediscovery or catalog expansion', async () => {
  const h = await fixture({ holdParent: true }), read = vi.spyOn(h.skills, 'read')
  const prepare = h.host.tools.prepareTaskSkills.bind(h.host.tools)
  const catalogPairs: Array<{ before: unknown; after: unknown }> = []
  vi.spyOn(h.host.tools, 'prepareTaskSkills').mockImplementation(async (runId, signal) => {
    const selected = h.host.tools.runCapabilitySelection(runId)
    const before = await h.host.tools.describeRun(runId)
    const result = await prepare(runId, signal)
    if (selected.skills?.includes('orchestrate-courseware') && result.length)
      catalogPairs.push({ before, after: await h.host.tools.describeRun(runId) })
    return result
  })
  const parent = await h.engine.start(h.input('parent', { instruction: 'PARENT_PRIVATE_GOAL',
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'document' }] }], capabilityProfile: 'glx',
    context: [{ role: 'assistant', content: 'PARENT_PRIVATE_HISTORY' }] }))
  await h.sending
  const runner = new NativeTaskRunner({ engine: () => h.engine })
  const rootText = bundledSkills.files['skills/orchestrate-courseware/SKILL.md']
  const expectedVersion = `sha256:${createHash('sha256').update('skills/orchestrate-courseware/SKILL.md').update(rootText).digest('hex')}`
  for (const surfaceId of ['page-a', 'page-b']) {
    const snapshot = await h.host.internalAPI.read(h.session.documentId)
    if (snapshot.model.kind !== 'course-v10') throw new Error('Missing course')
    const page = componentProjectFiles(snapshot.model.project, snapshot.model.resources).find(file => file.kind === 'structure'
      && file.target?.kind === 'container' && file.target.container.kind === 'surface' && file.target.container.surfaceId === surfaceId)!.path
    expect(await h.host.tools.execute(parent.runId, `read-${surfaceId}`, { name: 'project.read', input: { path: page } })).toMatchObject({ kind: 'read' })
    const documentGrant = await h.host.tools.prepareNativeDocument(parent.runId, { path: page })
    const copyRoot = path.join(h.directory, surfaceId); await mkdir(copyRoot)
    const result = await runner.run({ runId: parent.runId, jobId: surfaceId, taskId: surfaceId,
      permission: 'workspace', copyRoot, documentGrant, sources: [], intent: { goal: `说明本页 ${surfaceId}`,
        target: { path: page }, delivery: 'document', capabilityProfile: 'glx', skills: ['orchestrate-courseware', 'orchestrate-courseware'] } })
    expect(result).toMatchObject({ status: 'verified' })
    const child = (await h.engine.read(result.childRunId!))!
    expect(child.tools).toEqual([])
    const request = h.requests.at(-1)!, methods = skillMessages(request.messages)
    expect(methods).toHaveLength(1)
    expect(skillEntry(methods[0]!)).toEqual({ skill: 'orchestrate-courseware', result: { kind: 'read', data: {
      status: 'read', skill: 'orchestrate-courseware', path: 'SKILL.md', version: expectedVersion, content: rootText, truncated: false } } })
    expect(child.initialPayload!.automaticContext.some(context => context.provenance.id === `task-skill:orchestrate-courseware:SKILL.md@${expectedVersion}`)).toBe(true)
    expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_HISTORY')
    expect(JSON.stringify(request.messages)).not.toContain('PARENT_PRIVATE_GOAL')
    expect(request.tools!.map(tool => tool.name)).not.toContain('object.insert')
    expect(child.input.documents[0]!.writable).toEqual([{ kind: 'course-surface', surfaceId }])
  }
  expect(read.mock.calls).toHaveLength(2)
  expect(read.mock.calls.every(([input]) => input.path === 'SKILL.md' && input.offset === 0 && input.limit === 64_000)).toBe(true)
  expect(catalogPairs).toHaveLength(2)
  for (const pair of catalogPairs) expect(pair.after).toEqual(pair.before)
  expect(h.requests[2]!.tools).toEqual(h.requests[1]!.tools)
  h.release(); await h.engine.wait(parent.runId)
})

it('keeps general tasks without explicit Skills and frozen checkers free of production Skill bodies', async () => {
  const h = await fixture({ holdParent: true }), read = vi.spyOn(h.skills, 'read')
  const parent = await h.engine.start(h.input('parent'))
  await h.sending
  expect(skillMessages(h.requests[0]!.messages)).toEqual([])
  expect(JSON.stringify(h.requests[0]!.tools)).not.toContain('orchestrate-courseware')
  const snapshot = await h.host.internalAPI.read(h.session.documentId)
  if (snapshot.model.kind !== 'course-v10') throw new Error('Missing frozen course')
  const checker = await h.engine.start(h.input('checker', { permission: 'read-only', capabilityProfile: 'general',
    skills: ['orchestrate-courseware'] }), undefined, undefined, {
    delegatedBy: { runId: parent.runId, jobId: 'frozen-checker' }, frozenReview: { candidateId: 'candidate-original',
      sourceJob: 'delegate-original', scopes: [{ path: 'pages/page-a.json', version: 'scope-original', locationId: 'page-a',
        snapshot: { ...snapshot, model: snapshot.model } }] } })
  await h.engine.wait(checker.runId)
  expect(skillMessages(h.requests[1]!.messages)).toEqual([])
  expect(JSON.stringify(h.requests[1]!.messages)).not.toContain('创建与续写正式作品')
  expect(h.requests[1]!.tools!.map(tool => tool.name)).toContain('context.read')
  expect(h.requests[1]!.tools!.every(tool => ['context.read', 'view.click', 'view.input', 'view.observe'].includes(tool.name))).toBe(true)
  expect(read).not.toHaveBeenCalled()
  h.release(); await h.engine.wait(parent.runId)
})

it('gives a file-delivery planner the selected reference in its first request without loading the production root', async () => {
  const h = await fixture({ holdParent: true }), read = vi.spyOn(h.skills, 'read')
  const parent = await h.engine.start(h.input('planning-parent'))
  await h.sending
  const copyRoot = path.join(h.directory, 'planning-job'); await mkdir(copyRoot)
  const runner = new NativeTaskRunner({ engine: () => h.engine })
  const reference = 'references/creation-plan.md'
  const result = await runner.run({ runId: parent.runId, jobId: 'planner', taskId: 'planner', permission: 'workspace',
    copyRoot, sources: [], intent: { delivery: 'files', outputs: ['策划.md'], goal: '规划一件新作',
      skills: [`orchestrate-courseware#${reference}`] } })
  const child = (await h.engine.read(result.childRunId!))!
  const methods = skillMessages(h.requests[1]!.messages)
  expect(methods).toHaveLength(1)
  const data = skillEntry(methods[0]!).result
  expect(data).toMatchObject({ kind: 'read', data: { skill: 'orchestrate-courseware', path: reference,
    content: bundledSkills.files['skills/orchestrate-courseware/references/creation-plan.md'], truncated: false } })
  if (data.kind !== 'read') throw new Error('Missing planning reference')
  expect(child.initialPayload!.automaticContext.some(context => context.provenance.id
    === `task-skill:orchestrate-courseware:${reference}@${data.data.version}`)).toBe(true)
  expect(read.mock.calls.map(([input]) => input.path)).toEqual([reference])
  expect(h.requests[1]!.tools!.map(tool => tool.name)).not.toContain('object.insert')
  h.release(); await h.engine.wait(parent.runId)
})

it('keeps an unavailable explicit Skill as an attributed error rather than claiming its body was read', async () => {
  const h = await fixture()
  const run = await h.engine.start(h.input('missing', { skills: ['missing-method'] }))
  const settled = await h.engine.wait(run.runId), methods = skillMessages(h.requests[0]!.messages)
  expect(methods).toHaveLength(1)
  expect(skillEntry(methods[0]!)).toMatchObject({ skill: 'missing-method', result: { kind: 'error', code: 'unknown-skill' } })
  expect(skillEntry(methods[0]!).result).not.toHaveProperty('data')
  expect(settled.initialPayload!.automaticContext.some(context => context.provenance.id === 'task-skill:missing-method:SKILL.md:unavailable')).toBe(true)
  expect(settled.tools).toEqual([])
})

it('uses the source owner cursor and version for a partial grapheme page without silently claiming completeness', async () => {
  const body = 'A👩‍💻B🧠TAIL', bundle = new BundledSkillService({ manifest: { skills: [{ name: 'long-method', description: 'Paged method',
    path: 'skills/long-method/SKILL.md', references: [], version: 'manifest' }] }, files: { 'skills/long-method/SKILL.md': body } })
  const reads: Array<Parameters<SkillServicePort['read']>[0]> = []
  const skills: SkillServicePort = { catalog: (...args) => bundle.catalog(...args), read: async input => {
    reads.push(input); return bundle.read({ ...input, limit: 4 })
  } }
  const h = await fixture({ skills }), run = await h.engine.start(h.input('partial', { skills: ['long-method'] }))
  await h.engine.wait(run.runId)
  const method = skillEntry(skillMessages(h.requests[0]!.messages)[0]!)
  expect(method.result.kind).toBe('read')
  if (method.result.kind !== 'read') throw new Error('Missing owner page')
  expect(method.result.data).toMatchObject({ content: 'A👩‍💻B🧠', truncated: true, nextOffset: 4 })
  expect(method.result.data.content.length).toBeGreaterThan(method.result.data.nextOffset!)
  expect(reads).toEqual([{ skill: 'long-method', path: 'SKILL.md', offset: 0, limit: 64_000 }])
  expect(await bundle.read({ skill: 'long-method', path: 'SKILL.md', version: method.result.data.version, offset: 4, limit: 4 }))
    .toMatchObject({ content: 'TAIL', truncated: false, version: method.result.data.version })
})

it('rechecks current scoped bytes on continuation and does not append an equal current body twice', async () => {
  const body = '---\nname: method\ndescription: Explicit scoped method\n---\nMETHOD_VERSION_ONE\n'
  let filename!: string
  const h = await fixture({ skills: async directory => {
    const roots = path.join(directory, 'skills'), folder = path.join(roots, 'method')
    await mkdir(folder, { recursive: true }); filename = path.join(folder, 'SKILL.md'); await writeFile(filename, body)
    return new ScopedSkillService(new BundledSkillService(bundledSkills), async () => [
      { source: 'workspace', directory: roots, authorizedRoot: directory }])
  } })
  const read = vi.spyOn(h.skills, 'read')
  const input = h.input('continuation', { skills: ['workspace/method'] })
  const first = await h.engine.start(input); await h.engine.wait(first.runId)
  const original = skillMessages(h.requests[0]!.messages)[0]!
  const firstEntry = skillEntry(original)
  const version = `sha256:${createHash('sha256').update(await realpath(filename)).update(body).digest('hex')}`
  expect(firstEntry).toMatchObject({ result: { kind: 'read', data: { content: body, version } } })
  const second = await h.engine.resume(first.runId, { ...input, context: [original] }); await h.engine.wait(second.runId)
  expect(skillMessages(h.requests[1]!.messages)).toEqual([original])
  const updated = body.replace('METHOD_VERSION_ONE', 'METHOD_VERSION_TWO'); await writeFile(filename, updated)
  const third = await h.engine.resume(second.runId, input); await h.engine.wait(third.runId)
  const latest = skillEntry(skillMessages(h.requests[2]!.messages)[0]!)
  expect(latest).toMatchObject({ result: { kind: 'read', data: { content: updated, truncated: false } } })
  if (latest.result.kind !== 'read') throw new Error('Missing updated method')
  expect(latest.result.data.version).not.toBe(version)
  expect(JSON.stringify(h.requests[2]!.messages)).not.toContain('METHOD_VERSION_ONE')
  expect(read).toHaveBeenCalledTimes(3)
})

it('stops a cancelled preparation before publishing a late Skill body or sending a model request', async () => {
  const bundled = new BundledSkillService(bundledSkills)
  let release!: () => void, entered!: () => void, runId: string | undefined
  const gate = new Promise<void>(resolve => { release = resolve }), reading = new Promise<void>(resolve => { entered = resolve })
  const skills: SkillServicePort = { catalog: (...args) => bundled.catalog(...args), read: async (input, id) => {
    runId = id; const result = await bundled.read(input); entered(); await gate; return result
  } }
  const h = await fixture({ skills }), controller = new AbortController()
  const starting = h.engine.start(h.input('cancel', { skills: ['orchestrate-courseware'], capabilityProfile: 'glx',
    documents: [{ documentId: h.session.documentId, writable: [{ kind: 'course-surface', surfaceId: 'page-a' }] }] }),
  undefined, undefined, { signal: controller.signal })
  const rejection = expect(starting).rejects.toMatchObject({ name: 'AbortError' })
  await reading; controller.abort(); release(); await rejection
  expect(h.requests).toEqual([])
  expect(await h.host.internalAPI.read(h.session.documentId)).toMatchObject({ revision: 0, undoDepth: 0 })
  await expect(h.host.tools.describeRun(runId!)).rejects.toThrow()
})
