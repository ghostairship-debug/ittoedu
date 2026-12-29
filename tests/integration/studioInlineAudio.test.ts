// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { estimateSerializedTokens, PreparedPayloadTokenEstimator } from '../../src/core/execution/modelContextBudget'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'
import { ExecutionSettingsStore } from '../../src/main/workbench/providers/ExecutionSettingsStore'
import { ModelKnowledgeService } from '../../src/main/workbench/providers/ModelKnowledgeService'
import { serializeModelPayload } from '../../src/main/workbench/providers/ModelProviderRouter'
import { OpenAIChatProvider } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { settingsAcceptAudio } from '../../src/shared/workbench/executionSettings'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

it('sends only the explicit studio WAV to the audio-capable frozen Chat route and keeps history textual', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'studio-inline-audio-'))
  try {
    await writeFile(path.join(directory, 'model-knowledge-v1.json'), JSON.stringify({
      source: 'models.dev', updatedAt: new Date().toISOString(), models: [
        { provider: 'fixture', id: 'speech', inputModalities: ['text', 'audio'] },
        { provider: 'fixture', id: 'picture', inputModalities: ['text', 'image'] },
      ],
    }))
    const settings = new ExecutionSettingsStore({ directory,
      modelKnowledge: new ModelKnowledgeService({ directory, fetch: async () => { throw new Error('offline') } }),
      encryption: { isEncryptionAvailable: () => true, encryptString: () => Buffer.from([42]), decryptString: () => 'fixture' } })
    const { connection } = await settings.saveConnection({ apiKey: 'fixture', connection: { provider: 'fixture',
      baseURL: 'https://fixture.invalid/v1', accountId: 'test', protocol: 'openai-chat', authKind: 'api-key', billing: { kind: 'unknown' },
      capabilities: { tools: 'supported', stream: 'supported', reasoning: 'unknown', vision: 'unknown' } } })
    await settings.saveProfile({ roles: {
      conversation: { connectionId: connection.id, model: 'alias', capabilityModel: 'fixture/speech' },
      vision: { connectionId: connection.id, model: 'picture' }, imageEdit: null, imageGenerate: null,
    } })
    const view = await settings.read()
    expect(settingsAcceptAudio(view, false)).toBe(true)
    expect(settingsAcceptAudio(view, true)).toBe(false)
    const selection = await settings.snapshot('conversation')
    const attachments = new AttachmentService({ directory: path.join(directory, 'media'), resolveAuthorizedPath: async () => { throw new Error('no paths') } })
    // One second of mono PCM silence, 16 kHz.
    const bytes = Buffer.concat([Buffer.from('UklGRiR9AABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQB9AAA=', 'base64'), Buffer.alloc(32000)])
    const snapshot = await attachments.receiveBytes({ name: 'selection.wav', bytes, source: { kind: 'file' } })
    const compiler = new PayloadCompiler({ attachments, serializePayload: serializeModelPayload })
    const compile = (model: ModelSelection, delivery?: 'inline' | 'source') => compiler.compile({ selection: model, tools: [],
      input: { id: 'studio', capturedAt: 1, context: [], instruction: '听选段', attachments: [
        { attachmentId: snapshot.id, representationId: 'original-file', role: 'reference', delivery },
      ] } })
    const initial = await compile(selection, 'inline')
    const prepared = compiler.finalize({ ...initial, selection })
    const encoded = bytes.toString('base64')
    expect(prepared.manifest.totals).toMatchObject({ representationBytes: bytes.length, base64Characters: encoded.length })
    const reread = readContextMessage(prepared.messages[0]!, { sourceId: 'run:1:0', offset: 0, maxChars: 12000 })
    expect(JSON.stringify(reread)).not.toContain(encoded)

    let received = ''
    const provider = new OpenAIChatProvider({ credentialResolver: async () => 'fixture', fetch: async (_, init) => {
      received = String(init?.body)
      return new Response('data: {"id":"local","model":"alias","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } })
    } })
    const estimate = new PreparedPayloadTokenEstimator()
    const request = provider.prepare({ ...prepared, selection }, { measurePayload: body => estimate.estimate(body) })
    let result = ''
    for await (const event of request.stream('local')) result = event.type
    expect(result).toBe('response.completed')
    expect(JSON.parse(received)).toMatchObject({ model: 'alias', messages: [{ role: 'user', content: expect.arrayContaining([
      { type: 'input_audio', input_audio: { format: 'wav', data: encoded } },
    ]) }] })
    expect(request.tokens).toBe(estimateSerializedTokens(received))
    expect(request.tokens).toBeLessThan(1000)

    const unsupported = await compile(await settings.snapshot('vision'), 'inline')
    expect(unsupported.serialized).toContain('本次没有发送声音')
    for (const fallback of [await compile(selection), await compile(selection, 'source'),
      unsupported, await compile({ ...selection, apiProtocol: 'openai-responses' }, 'inline')]) {
      expect(fallback.manifest.explicitAttachments[0]?.delivery).toBe('source')
      expect(fallback.serialized).not.toContain(encoded)
    }
  } finally {
    if (path.dirname(directory) === path.resolve(tmpdir())) await rm(directory, { recursive: true, force: true })
  }
})
