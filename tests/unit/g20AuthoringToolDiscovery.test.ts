// @vitest-environment node
import { expect, it } from 'vitest'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { agentFileSchemas } from '../../src/core/tools/AgentFileTools'
import { agentFileTools } from '../../src/core/tools/AgentFileExtensions'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'

it('serializes a single file.write object and keeps physical input parsing separate from the seven extensions', () => {
  const write = ordinaryTools.find(tool => tool.name === 'file.write')!
  expect(agentFileTools.map(tool => tool.name).sort()).toEqual([
    'file.archive', 'file.copy', 'file.mkdir', 'file.move', 'file.rename', 'file.trash', 'file.versions',
  ])
  const body = JSON.parse(serializeModelRequest({ selection: {
    model: 'fixture', connection: { id: 'fixture', revision: 1, provider: 'fixture', protocol: 'openai-chat',
      baseURL: 'http://127.0.0.1:1/v1', accountId: 'fixture', auth: { kind: 'api-key', credentialRef: 'fixture' },
      billing: { kind: 'unknown' }, capabilities: { tools: 'supported', stream: 'supported', reasoning: 'unknown', vision: 'unknown' } },
  }, messages: [{ role: 'user', content: 'fixture' }], tools: [write] }))
  const parameters = body.tools[0].function.parameters
  expect(parameters).toMatchObject({ type: 'object', properties: { mode: { enum: ['create', 'replace'] } } })
  expect(parameters).not.toHaveProperty('oneOf')
  expect(agentFileSchemas['file.write'].parse({ mode: 'create', path: 'lesson.html', content: '<h1>课例</h1>' }).mode).toBe('create')
  expect(agentFileSchemas['file.write'].parse({ mode: 'create', content: '未命名' }).mode).toBe('create')
  expect(agentFileSchemas['file.write'].safeParse({ mode: 'replace', content: '没有替换路径' }).success).toBe(false)
  // replace no longer needs a prior read; a supplied expectedVersion is still checked when writing.
  expect(agentFileSchemas['file.write'].parse({ mode: 'replace', path: 'lesson.html', content: '<h1>课例</h1>' }).mode).toBe('replace')
})
