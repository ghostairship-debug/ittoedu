import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createGlxModel, readGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { modelToolResult } from '../../src/core/tools/modelToolResult'
import { ExecutionModelImageProjection } from '../../src/main/workbench/execution/ExecutionModelImageProjection'
import { hostWorkFactSignature } from '../../src/main/workbench/execution/hostWorkFacts'
import { serializeChatGPTResponsesRequest } from '../../src/main/workbench/providers/ChatGPTResponsesProvider'
import type { ExecutionCompletionIssue } from '../../src/main/workbench/execution/executionOutcome'
import type { ModelChatMessage, ModelSelection } from '../../src/shared/workbench/modelProvider'
import { closeTestDocuments } from './closeTestDocuments'

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex')
const reduction = (before: number, after: number) => ({ before, after, saved: before - after, fraction: before > 0 ? (before - after) / before : null })
export function payloadCostProjectFixture() {
  const files: Record<string, Uint8Array> = {}
  let index = '<!doctype html><meta charset="utf-8"><h1>Fixed title</h1>'
  for (let scene = 1; scene <= 8; scene++) {
    const path = `scenes/scene-${scene}.js`
    const lines = Array.from({ length: 128 }, (_, line) =>
      `export const note_${line} = "场景${scene}的第${line + 1}条可编辑说明，保留邻近稿件与交互参数。";`)
    if (scene === 1) lines.unshift('export const TARGET_VALUE = 1;')
    files[path] = Buffer.from(lines.join('\n'))
    index += `<script type="module" src="./${path}"></script>`
  }
  files['index.html'] = Buffer.from(index)
  return createGlxModel({ title: 'W7 payload cost fixture', files })
}

type Page = { hasMore: boolean; nextOffset?: number; version: string }
type DirectoryPage = Page & { files: Array<{ path: string; type: string }> }
type TextPage = Page & { content: string }

export type ModulePayloadInput = { archive?: string; modulePath?: string; oldText?: string; newText?: string }

/** GLX originals are independent files. Compare reading every text file with
 * reading a known target, then replace or patch only that file in a private session. */
export async function measureModulePayload(input: ModulePayloadInput = {}) {
  const pristine = input.archive ? await readGlxModel(input.archive) : payloadCostProjectFixture()
  const before = structuredClone(modelToProjectData(pristine))
  const textFiles = Object.keys(before.files).filter(path => typeof before.files[path] === 'string').sort()
  const modulePath = input.modulePath ?? 'scenes/scene-1.js'
  const original = before.files[modulePath]
  assert(typeof original === 'string', 'Select an existing GLX text file')
  const oldText = input.oldText ?? 'TARGET_VALUE = 1', newText = input.newText ?? 'TARGET_VALUE = 2'
  assert(oldText && oldText !== newText && original.split(oldText).length === 2, 'Measured edit must change exactly one source match')
  const expected = structuredClone(before)
  expected.files[modulePath] = original.replace(oldText, () => newText)
  const measured = []
  for (const label of ['all-text-files-then-replace', 'single-file-replace', 'single-file-patch'] as const) {
    const root = await mkdtemp(join(tmpdir(), 'w7-glx-'))
    const host = new DocumentHostService(join(root, 'journal'))
    const runId = randomUUID()
    try {
      const copy = join(root, 'copy.glx')
      if (input.archive) await copyFile(input.archive, copy)
      const { documentId } = input.archive ? await host.open(copy) : await host.createGlx(structuredClone(pristine))
      const session = host.registry.get(documentId)
      await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
      let readRequestBytes = 0, readResultBytes = 0, readPages = 0, listPages = 0, readSourceBytes = 0
      async function invoke(name: string, args: Record<string, unknown>) {
        const request = { name, input: { source: 'project', ...args } }
        const result = modelToolResult(name, await host.tools.execute(runId, randomUUID(), request),
          { tool: name, input: request.input })
        assert(result.kind === 'read', result.kind === 'error' ? result.message : 'Expected a tool receipt')
        return { data: result.data, requestBytes: jsonBytes(request), resultBytes: jsonBytes(result) }
      }
      async function* pages<T extends Page>(name: 'file.list' | 'file.read', args: Record<string, unknown>) {
        let offset = 0, version: string | undefined
        for (;;) {
          const result = await invoke(name, { ...args, ...(offset && { offset }), ...(version && { version }) })
          readRequestBytes += result.requestBytes
          readResultBytes += result.resultBytes
          const page = result.data as T
          yield page
          if (!page.hasMore) return
          assert(page.nextOffset !== undefined && page.nextOffset > offset, 'Reader must make progress')
          offset = page.nextOffset
          if (name === 'file.read') version = page.version
        }
      }
      const paths: string[] = []
      if (label === 'all-text-files-then-replace') {
        for await (const page of pages<DirectoryPage>('file.list', {})) {
          listPages++
          paths.push(...page.files.filter(file => file.type === 'text').map(file => file.path))
        }
        assert.deepEqual(paths.sort(), textFiles)
      } else paths.push(modulePath)
      let expectedVersion: string | undefined, selected = ''
      for (const path of paths) {
        let source = ''
        for await (const page of pages<TextPage>('file.read', { path, limit: 4096 })) {
          readPages++
          assert.equal(typeof page.content, 'string')
          source += page.content
          if (path === modulePath) expectedVersion = page.version
        }
        assert.equal(source, before.files[path])
        readSourceBytes += Buffer.byteLength(source)
        if (path === modulePath) selected = source
      }
      assert(expectedVersion)
      const target = { path: modulePath, expectedVersion }
      const writeTool = label === 'single-file-patch' ? 'file.patch' : 'file.write'
      const write = await invoke(writeTool, writeTool === 'file.patch' ? { ...target, oldText, newText }
        : { ...target, mode: 'replace', content: selected.replace(oldText, () => newText) })
      assert.equal((write.data as { status: string }).status, 'applied')
      const after = session.read()
      assert.equal(after.undoDepth, 1)
      assert.deepEqual(structuredClone(modelToProjectData(after.model)), expected, 'A payload leg changed unrelated content or author state')
      assert.deepEqual(structuredClone(after.model.resources.glx), structuredClone(pristine.resources.glx))
      measured.push({ label, filesRead: paths.length, listPages, readPages, readSourceBytes, readRequestBytes, readResultBytes,
        writeTool, writeRequestBytes: write.requestBytes, writeResultBytes: write.resultBytes,
        totalReadWriteBytes: readRequestBytes + readResultBytes + write.requestBytes + write.resultBytes })
    } finally {
      await host.tools.stop(runId)
      await closeTestDocuments(host)
      await rm(root, { recursive: true, force: true, maxRetries: 4 })
    }
  }
  const source = input.archive ? await readGlxModel(input.archive) : pristine
  assert.deepEqual(structuredClone(modelToProjectData(source)), before)
  assert.deepEqual(structuredClone(source.resources.glx), structuredClone(pristine.resources.glx))
  return { source: { kind: input.archive ? 'glx-archive-private-copy' : 'glx-fixture', textFileCount: textFiles.length,
    selectedModuleSourceSha256: hash(original) }, legs: measured,
    contentReduction: reduction(measured[0]!.totalReadWriteBytes, measured[1]!.totalReadWriteBytes),
    patchReduction: reduction(measured[0]!.totalReadWriteBytes, measured[2]!.totalReadWriteBytes),
    sameCanonicalResult: true, sourceUntouched: true,
    scope: 'JSON tool requests and model receipts including all read pages. Single-file legs start with the target path. No token, timing or paid-request savings are inferred.' }
}
const costSelection: ModelSelection = { model: 'gpt-6.1-terra', parameters: { reasoning: { effort: 'xhigh' } }, connection: {
  id: 'fixture', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
  accountId: 'fixture', auth: { kind: 'oauth', credentialRef: 'fixture' }, billing: { kind: 'unknown' },
  capabilities: { tools: 'supported', stream: 'supported', vision: 'supported', reasoning: 'supported' } } }
export async function measureImagePayload(source?: { bytes: Uint8Array; mimeType: string }) {
  const bytes = source?.bytes ?? await sharp({ create: { width: 3072, height: 1536, channels: 4, background: '#fcfdf8' } })
    .composite([{ input: Buffer.from('<svg width="3072" height="1536"><path d="M0 0L3072 1536M0 1536L3072 0" stroke="#19433d" stroke-width="2"/></svg>') }])
    .png({ compressionLevel: 0 }).toBuffer()
  const mimeType = source?.mimeType ?? 'image/png', originalHash = hash(bytes)
  const message: ModelChatMessage = { role: 'user', content: [{ type: 'text', text: 'Read this authorized observation.' },
    { type: 'image_url', image_url: { url: `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}` } }] }
  const originals = [message], before = serializeChatGPTResponsesRequest({ selection: costSelection, messages: originals })
  const projected = await new ExecutionModelImageProjection().project(originals, { runId: 'w7-cost', originals })
  const after = serializeChatGPTResponsesRequest({ selection: costSelection, messages: projected })
  assert.equal(hash(bytes), originalHash)
  assert.equal(serializeChatGPTResponsesRequest({ selection: costSelection, messages: originals }), before)
  return { source: source ? 'supplied-image-read-only' : 'generated-deterministic-diagram-fixture', originalSha256: originalHash,
    originalImageBytes: bytes.byteLength, providerBody: reduction(Buffer.byteLength(before), Buffer.byteLength(after)),
    derivativeApplied: projected[0] !== originals[0], originalRetainedExactly: true,
    scope: 'Actual current OAuth serializer body bytes, including representation metadata and original-read address; no model call.' }
}
export function measureHostFactPayload() {
  const base: ExecutionCompletionIssue = { callId: 'create-job', name: 'delegate.agent', status: 'pending',
    kind: 'delegation', job: 'delegate-one', message: '正在形成候选' }
  const captures = Array.from({ length: 20 }, (_, index) => [{ ...base, requestId: `request-${index}`, receiptCallId: `poll-${index}` }])
  captures.push([{ ...base, status: 'unverified', message: '候选完成，等待回读', requestId: 'request-final', receiptCallId: 'poll-final' }])
  let rawSignature = '', projectedSignature = '', before = 0, after = 0, beforeCount = 0, afterCount = 0
  for (const issues of captures) {
    const fragment = { currentWork: { remainingOperations: issues } }, raw = JSON.stringify(issues)
    const projected = hostWorkFactSignature('remainingOperations', issues)
    if (raw !== rawSignature) { before += jsonBytes(fragment); beforeCount++; rawSignature = raw }
    if (projected !== projectedSignature) { after += jsonBytes(fragment); afterCount++; projectedSignature = projected }
  }
  assert.equal(afterCount, 2)
  assert.notEqual(hostWorkFactSignature('remainingOperations', [{ ...base, status: 'unknown', receiptCallId: 'unknown-a' }]),
    hostWorkFactSignature('remainingOperations', [{ ...base, status: 'unknown', receiptCallId: 'unknown-b' }]))
  return { captures: captures.length, beforeAppendedFragments: beforeCount, afterAppendedFragments: afterCount,
    serializedHostFactFragments: reduction(before, after), statusChangeRetained: true, distinctUnknownReceiptsRetained: true,
    scope: 'Exact currentWork JSON fragments selected by the production fact-signature owner; raw tool receipts stay retained. Not total Engine request bytes.' }
}
export async function collectZeroModelPayloadCosts(input?: Parameters<typeof measureModulePayload>[0]) {
  return { version: 'glx-v2', mode: 'zero-model', providerCalls: 0,
    module: await measureModulePayload(input),
    image: await measureImagePayload(), hostFacts: measureHostFactPayload(),
    limitations: ['Synthetic deterministic baseline unless a real archive is explicitly supplied; this does not measure the old 51-minute task.',
      'All legs use current real owners and exact serialized bytes. Timing, quality and billed tokens require separate evidence.'] }
}
