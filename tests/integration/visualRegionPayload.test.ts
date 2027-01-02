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
        moveTarget: { x: 25, y: 20, dx: 20, dy: -10 }, time: 2.5,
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
    expect(content[1].text).toContain('移至 (25, 20)，位移 (20, -10)')
    expect(content[2].image_url.url).toBe('data:image/png;base64,' + bytes.toString('base64'))
    expect(payload.manifest.explicitAttachments[0].contentIndex).toBe(2)
    const deferred = await compiler.compile({ input: { ...input, attachments: [{ ...attachment, delivery: 'source' }] }, selection, tools: [] })
    expect(JSON.parse(deferred.serialized).messages[0].content[1].text).toContain('p:nth-child(4)')
    expect(deferred.manifest.totals.imageBytes).toBe(0)
    // Same bytes, two independently named locations, opposite capture completion order.
    const first = { ...attachment, region: { ...attachment.region!, id: 'r1', number: 1, page: 1, surfaceId: 'p2', pinned: true } }
    const second = { ...attachment, region: { ...attachment.region!, id: 'r2', number: 2, page: 4, surfaceId: 'p5', revision: 8 } }
    const documents = [{ documentId: 'file-123', revision: 8 }]
    for (const instruction of ['照①改②', '照②改①', '两处都加粗']) {
      const paired = await compiler.compile({ input: { ...input, instruction, attachments: [second, first] }, documents, selection, tools: [] })
      const parts = JSON.parse(paired.serialized).messages[0].content
      expect(parts).toHaveLength(5)
      expect(parts[0].text).toBe(instruction)
      expect(parts[1].text).toContain('①（历史截图')
      expect(parts[1].text).toContain(JSON.stringify(first.region))
      expect(parts[3].text).toContain('②（只读定位数据')
      expect(parts[3].text).toContain(JSON.stringify(second.region))
      expect(parts[2].image_url.url).toBe(content[2].image_url.url)
      expect(parts[4].image_url.url).toBe(content[2].image_url.url)
      expect(paired.manifest.explicitAttachments.map(item => item.contentIndex)).toEqual([2, 4])
    }
    const old = await compiler.compile({ input: { ...input, attachments: [first, second].map(ref => ({ ...ref, delivery: 'source' as const })) }, selection, tools: [] })
    expect(old.manifest.explicitAttachments.map(item => item.contentIndex)).toEqual([1, 2])
    expect(JSON.parse(old.serialized).messages[0].content[1].text).toMatch(/①.*未附截图像素/)
    const red = await sharp({ create: { width: 10, height: 12, channels: 4, background: '#cc4400' } }).png().toBuffer()
    const other = await service.receiveBytes({ name: '选区.png', bytes: red, source: { kind: 'paste' } })
    const distinct = inputAttachmentReferenceSchema.parse({ ...second, attachmentId: other.id,
      region: { ...second.region, mode: 'brush', stateId: 'ebb',
        candidates: [{ kind: 'html', id: '#intro', sourcePath: 'creatures.js', record: 'barnacle', key: 'intro', from: 82, to: 95 }] } })
    const indexOnly = await compiler.compile({ input: { ...input, attachments: [{ ...distinct, delivery: 'source' }] },
      documents, selection, tools: [] })
    const indexLabel = JSON.parse(indexOnly.serialized).messages[0].content[1].text as string
    expect(indexLabel).toMatch(/②.*未附截图像素/)
    expect(JSON.parse(indexLabel.slice(indexLabel.indexOf('{')))).toMatchObject({ attachmentId: other.id,
      readStatus: 'index-only', visualRegion: distinct.region })
    expect(indexLabel.split(JSON.stringify(distinct.region))).toHaveLength(2)
    expect(indexOnly.manifest.totals.imageBytes).toBe(0)
    for (const refs of [[distinct, first], [first, distinct]]) {
      const instruction = refs[0] === first ? '只改②，参考①' : '只改①，参考②'
      const paired = await compiler.compile({ input: { ...input, instruction, attachments: refs }, documents, selection, tools: [] })
      const parts = JSON.parse(paired.serialized).messages[0].content
      expect(parts[0].text).toBe(instruction)
      expect(parts[1].text).toContain(JSON.stringify(first.region))
      expect(parts[2].image_url.url).toBe(content[2].image_url.url)
      expect(parts[3].text).toContain(JSON.stringify(distinct.region))
      expect(parts[4].image_url.url).toBe('data:image/png;base64,' + red.toString('base64'))
    }
    const unresolved = { ...distinct, delivery: 'source' as const, region: { ...distinct.region!,
      candidates: [{ kind: 'canvas' as const, id: 'plot', role: 'candidate' as const }] } }
    const clues = await compiler.compile({ input: { ...input, attachments: [unresolved] }, documents, selection, tools: [] })
    expect(JSON.parse(clues.serialized).messages[0].content[1].text).toMatch(/②.*未附截图像素.*尚未确认.*内部图形没有独立地址/)
    const third = { ...second, region: { ...second.region, number: 3, originMessage: 'previous' } }
    const withGap = await compiler.compile({ input: { ...input, instruction: '照①改③', attachments: [third, first] }, selection, tools: [] })
    expect(JSON.parse(withGap.serialized).messages[0].content[3].text).toContain('③（历史截图')
    await expect(compiler.compile({ input: { ...input, attachments: [first, { ...second, region: { ...second.region, number: 1 } }] },
      selection, tools: [] })).rejects.toMatchObject({ code: 'duplicate-region' })
    await expect(compiler.compile({ input, tools: [], selection: { ...selection, connection: { ...selection.connection,
      capabilities: { ...selection.connection.capabilities, vision: 'unsupported' } } } })).rejects.toMatchObject({ code: 'vision-unavailable' })
  } finally { await rm(directory, { recursive: true, force: true }) }
})
