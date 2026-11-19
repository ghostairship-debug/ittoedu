// @vitest-environment node
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { generateBundledSkillArtifacts } from '../../scripts/generate-ai-capabilities'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { ExecutionEngine } from '../../src/main/workbench/execution/ExecutionEngine'
import { ExecutionEventStore } from '../../src/main/workbench/execution/ExecutionEventStore'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { BundledSkillService } from '../../src/main/workbench/skills/BundledSkillService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import type { ModelProvider, ModelRequest, ModelSelection } from '../../src/shared/workbench/modelProvider'

it('the thin creation root reaches the real first model request and each stage source is readable through the same Gateway', async () => {
  const projectRoot = path.resolve(__dirname, '../..')
  // Generate in memory: the integration owner publishes the shared bundles separately.
  const generated = await generateBundledSkillArtifacts(projectRoot)
  const skills = new BundledSkillService(JSON.parse(generated.bundle))
  const directory = await mkdtemp(path.join(tmpdir(), 'creation-planning-disclosure-'))
  const host = new DocumentHostService(path.join(directory, 'documents'))
  host.tools.configureHostServices({ skills })
  const requests: ModelRequest[] = []
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve }), sending = new Promise<void>(resolve => { entered = resolve })
  const provider: ModelProvider = { async *stream(request) {
    requests.push(structuredClone(request)); entered(); await gate
    yield { type: 'response.completed', requestId: request.requestId, sequence: 1, responseId: 'planning-disclosure', actualModel: 'fixture',
      nativeResponse: {}, finishReason: 'stop', toolCalls: [], assistant: { role: 'assistant', content: '已读取本次可用创作资料。' } }
  } }
  const selection: ModelSelection = { model: 'planning-fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture',
    protocol: 'openai-chat', baseURL: 'https://fixture.invalid', accountId: 'fixture-account', auth: { kind: 'api-key', credentialRef: 'unused' },
    billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'unknown' } } }
  const engine = new ExecutionEngine({ registry: host.registry, gateway: host.tools, provider, files: host.agentFiles,
    runs: new ExecutionRunStore(path.join(directory, 'runs')), events: new ExecutionEventStore({ directory: path.join(directory, 'events') }),
    initialCompiler: new PayloadCompiler({ attachments: { readRepresentation: async () => { throw new Error('No attachments in disclosure fixture') } }, serializePayload: serializeModelPayload }) })
  try {
    const rootText = await readFile(path.join(projectRoot, '.agents/skills/orchestrate-courseware/SKILL.md'), 'utf8')
    const version = `sha256:${createHash('sha256').update('skills/orchestrate-courseware/SKILL.md').update(rootText).digest('hex')}`
    const run = await engine.start({ conversationId: 'planning', taskId: 'planning', instruction: '根据给定材料创作可继续编辑的学习作品。',
      selection, documents: [], workspaceRoot: directory, permission: 'workspace', capabilityProfile: 'glx', skills: ['orchestrate-courseware'] })
    await sending
    const methods = requests[0]!.messages.filter(message => typeof message.content === 'string' && message.content.startsWith('本任务明确指定的 Skill（'))
    expect(methods).toHaveLength(1)
    const content = String(methods[0]!.content)
    expect(JSON.parse(content.slice(content.indexOf('\n') + 1))).toEqual({ skill: 'orchestrate-courseware', result: { kind: 'read', data: {
      status: 'read', skill: 'orchestrate-courseware', path: 'SKILL.md', version, content: rootText, truncated: false } } })
    expect((await engine.read(run.runId))?.initialPayload?.automaticContext).toEqual(expect.arrayContaining([
      expect.objectContaining({ provenance: expect.objectContaining({ id: `task-skill:orchestrate-courseware:SKILL.md@${version}` }) }),
    ]))
    for (const resource of ['references/creation-method.md', 'references/creation-plan.md', 'references/presentation-script.md', 'references/production.md']) {
      const result = await host.tools.execute(run.runId, `planning:${resource}`, { name: 'skills.read', input: { skill: 'orchestrate-courseware', path: resource, limit: 64000 } })
      expect(result).toMatchObject({ kind: 'read', data: { status: 'read', path: resource,
        content: await readFile(path.join(projectRoot, '.agents/skills/orchestrate-courseware', resource), 'utf8'), truncated: false } })
    }
    release(); await engine.wait(run.runId)
    expect(requests).toHaveLength(1)
  } finally {
    release(); await engine.shutdown()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
