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

it('keeps the presentation handoff with the requested skill and leaves ordinary requests free of production stages', async () => {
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
    const ordinary = '根据给定材料创作一场可继续编辑的分页讲演。'
    const run = await engine.start({ conversationId: 'planning', taskId: 'planning', instruction: ordinary,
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
    const instructions = [ordinary, ordinary + '可以自动推进到制作和保存。', ordinary + '请先让我审阅内容策划。', '只查一下制作参考。']
    for (const [index, instruction] of instructions.slice(1).entries()) {
      const next = await engine.start({ conversationId: `creation-${index}`, taskId: `creation-${index}`, instruction,
        selection, documents: [], workspaceRoot: directory, permission: 'workspace', ...(index === 1 && { capabilityProfile: 'glx' as const }),
        ...(index === 2 && { skills: ['orchestrate-courseware#references/production.md'] }) })
      await engine.wait(next.runId)
    }
    expect(requests).toHaveLength(instructions.length)
    for (const [index, request] of requests.entries()) {
      expect(request.messages.some(message => message.role === 'user'
        && JSON.stringify(message.content).includes(instructions[index]!))).toBe(true)
      const system = request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n')
      if (index > 0) {
        expect(JSON.stringify(request.tools)).not.toContain('默认审阅策划')
        expect(system).not.toMatch(/默认审阅策划|orchestrate-courseware|output\.slides|每幕用一个 html/)
        const selected = request.messages.filter(m => String(m.content).startsWith('本任务明确指定的 Skill（'))
        expect(selected).toHaveLength(index === 3 ? 1 : 0)
        if (index === 3) expect(String(selected[0].content)).toContain('references/production.md')
        continue
      }
      expect(system).toMatch(/默认审阅策划.{0,35}自动推进授权.{0,35}ask_user/)
      expect(system).toMatch(/内容策划.{0,12}呈现脚本.{0,12}正式制作/)
      const handoff = request.messages.find(message => message.role === 'system' && String(message.content).includes('output.slides'))
      const guidance = String(handoff?.content)
      expect(guidance).toContain('program:{create:"作品名.glx",save:true}')
      expect(guidance).toContain('默认交付原生 .glx')
      for (const meaning of [/呈现作者.{0,12}task/i, /每幕.{0,20}html.{0,12}自由构图/i, /上屏正文.{0,15}互动/,
        /讲者.{0,15}围栏外/, /共用\s*CSS.{0,10}一次/i, /素材.{0,45}已核实的画面/,
        /明确授权.{0,15}制作.{0,8}保存.{0,15}output\.slides/,
        /output\.slides.{0,10}create:.{0,20}\.glx.{0,6}save:\s*true/, /稿件保存后.{0,12}装配.{0,8}保存工程/])
        expect(guidance).toMatch(meaning)
    }
  } finally {
    release(); await engine.shutdown()
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  }
})
