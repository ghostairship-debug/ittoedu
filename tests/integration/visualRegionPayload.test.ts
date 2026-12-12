// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { AttachmentService } from '../../src/main/workbench/attachments/AttachmentService'
import { PayloadCompiler } from '../../src/core/execution/PayloadCompiler'
import { serializeModelRequest } from '../../src/main/workbench/providers/OpenAIChatProvider'
import { inputAttachmentReferenceSchema } from '../../src/shared/workbench/attachments'
import type { ModelSelection } from '../../src/shared/workbench/modelProvider'

it('delivers a region locator and masked PNG through the same frozen attachment without changing the instruction', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'visual-region-'))
  try {
    const service = new AttachmentService({ directory })
    const bytes = await sharp({ create: { width: 10, height: 12, channels: 4, background: '#0055cc' } }).png().toBuffer()
    const snapshot = await service.receiveBytes({ name: '选区.png', bytes, source: { kind: 'paste' } })
    const attachment = inputAttachmentReferenceSchema.parse({
      attachmentId: snapshot.id, representationId: 'original-image', role: 'reference', delivery: 'inline',
      region: { capturedAt: 200, mode: 'rectangle', documentId: 'file-123', revision: 7, file: 'test.html',
        viewport: { width: 512, height: 512 }, crop: { x: 5, y: 30, width: 10, height: 12 },
        candidates: [{ kind: 'html', id: 'p:nth-child(4)', from: 12, to: 45 }] },
    })
    const compiler = new PayloadCompiler({ attachments: new AttachmentService({ directory }), serializePayload: serializeModelRequest })
    const selection: ModelSelection = { model: 'vision-test', connection: { id: 'fixture', revision: 1, provider: 'fixture',
      protocol: 'openai-chat', baseURL: 'https://example.com', accountId: 'test', auth: { kind: 'api-key', credentialRef: 'test' },
      billing: { kind: 'metered' }, capabilities: { tools: 'supported', vision: 'supported', stream: 'supported', reasoning: 'unknown' } } }
    const input = { id: 'input', capturedAt: 300, instruction: '这里的字改大', context: [], attachments: [attachment] }
    const payload = await compiler.compile({ input, selection, tools: [] })
    const content = JSON.parse(payload.serialized).messages[0].content
    expect(content[0].text).toBe(input.instruction)
    expect(content[1].text).toContain(JSON.stringify(attachment.region))
    expect(content[2].image_url.url).toBe('data:image/png;base64,' + bytes.toString('base64'))
    expect(payload.manifest.explicitAttachments[0].contentIndex).toBe(2)
    const deferred = await compiler.compile({ input: { ...input, attachments: [{ ...attachment, delivery: 'source' }] }, selection, tools: [] })
    expect(JSON.parse(deferred.serialized).messages[0].content[1].text).toContain('p:nth-child(4)')
    expect(deferred.manifest.totals.imageBytes).toBe(0)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
