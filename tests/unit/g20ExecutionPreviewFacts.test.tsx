import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { executionDisplay } from '../../src/core/tools/executionDisplay'
import { ExecutionPreviewFacts } from '../../src/renderer/workbench/ExecutionPreviewFacts'
import { WorkspaceMediaSourceProvider, type WorkspaceMediaSource } from '../../src/renderer/lessonWorkspace/workspaceMediaSourceContext'
import type { ExecutionRunRecord } from '../../src/shared/workbench/execution'

afterEach(cleanup)

const identity = { documentId: 'page', epoch: 'opened', revision: 0 }
const root = 'D:\\观察记录', path = root + '\\甲班 (上午)\\田野 (记录 1).html'
const draft = { callId: 'write', status: 'verified', path, identity }
function preview(data: object): ExecutionRunRecord {
  return {
    schemaVersion: 1, runId: 'run', version: 1, status: 'completed', createdAt: 1, updatedAt: 2,
    input: { workspaceRoot: root } as ExecutionRunRecord['input'],
    messages: [], initialMessageCount: 0, requests: [],
    documentPaths: { original: root + '\\田野 (记录 1).html' },
    previewDeltas: [{ ...identity, sessionId: 'preview', kind: 'closed', text: '预览观察已结束', at: 2 }],
    tools: [{ callId: 'write', state: 'returned', providerCallId: 'provider', requestId: 'request',
      call: { name: 'file.write', input: { mode: 'create' } }, result: { kind: 'read', data } }],
  }
}

it('identifies a directly written page at preview time, separately from later unsaved edits', () => {
  const run = preview({ saved: true, path, effectiveDraft: draft })
  const { rerender } = render(<ExecutionPreviewFacts run={run} />)
  const panel = screen.getByRole('region', { name: '预览记录' })
  expect(panel).toHaveTextContent('甲班 (上午)/田野 (记录 1).html · 版本 0')
  expect(panel).toHaveTextContent('预览时已保存')
  expect(panel).not.toHaveTextContent('此版保存未确认')
  const workbookTabs = { tabs: [{ kind: 'document', name: '田野 (记录 1).html', documentId: 'page', dirty: true }] } as unknown as WorkspaceMediaSource['workbookTabs']
  rerender(<WorkspaceMediaSourceProvider directory={root} workbookTabs={workbookTabs}>
    <ExecutionPreviewFacts run={run} />
  </WorkspaceMediaSourceProvider>)
  expect(screen.getByRole('region', { name: '预览记录' })).toHaveTextContent('预览时已保存 · 当前稿有未保存的修改')
})

it.each([
  { saved: false, path, effectiveDraft: draft },
  { saved: true, path },
  { saved: true, path, effectiveDraft: { ...draft, status: 'stale' } },
  { saved: true, path, effectiveDraft: { ...draft, callId: 'other' } },
  { saved: true, path, effectiveDraft: { ...draft, path: root + '\\田野 (记录 1).html' } },
  ...[{ documentId: 'original' }, { epoch: 'reopened' }, { revision: 1 }].map(change =>
    ({ saved: true, path, effectiveDraft: { ...draft, identity: { ...identity, ...change } } })),
])('keeps the preview unconfirmed without this exact write and revision (%#)', data => {
  render(<ExecutionPreviewFacts run={preview(data)} />)
  expect(screen.getByRole('region', { name: '预览记录' })).toHaveTextContent('此版保存未确认')
})

function reviewedExport() {
  const run = preview({})
  const source = { documentId: 'original', epoch: 'source', revision: 4 }
  const host = { origin: 'host', state: 'returned', providerCallId: 'host', requestId: 'delivery' } as const
  const operationId = 'drag'
  const delta = run.previewDeltas![0]!
  delta.bindingVersion = 1
  delta.operationId = operationId
  const output = { status: 'written', ...source, exportedRevision: 4, currentRevision: 4, path, format: 'html-offline' }
  const review = { identity: { ...identity, bindingVersion: 1 },
    actionReceipt: { operationId, dispatch: 'dispatched', application: 'applied', goal: 'unverified' },
    check: { status: 'passed', steps: [{ target: { label: '划动登记' }, expectation: { status: 'matched' } }] } }
  run.tools = [
    { ...host, callId: 'save', call: { name: 'file.save', input: {} },
      result: { kind: 'read', data: { status: 'saved', ...source, savedRevision: 4, currentRevision: 4, dirty: false } } },
    { ...host, callId: 'export', hostExpectedDocument: source, call: { name: 'document.export', input: {} },
      result: { kind: 'read', data: output } },
    { ...host, callId: 'revisit', call: { name: 'view.check', input: { path: '甲班 (上午)/田野 (记录 1).html' } },
      result: { kind: 'read', data: review } },
  ]
  return { run, output, review, view: run.tools[2]! }
}

it('labels the exported preview with its source revision without inferring a save or goal from matching readouts', () => {
  const { run } = reviewedExport()
  const display = executionDisplay(run)
  expect(display.preview?.saved).toBe(false)
  render(<ExecutionPreviewFacts run={display} />)
  const panel = screen.getByRole('region', { name: '预览记录' })
  expect(panel).toHaveTextContent('甲班 (上午)/田野 (记录 1).html · 导出页')
  expect(panel).toHaveTextContent('已从源稿版本 4 导出')
  expect(panel).toHaveTextContent('操作已发出，结果未验证')
  expect(panel).not.toHaveTextContent(/版本 0|已保存|保存未确认|符合预期/)
})

it('matches a host observation by its actual export path, document, source version and request', () => {
  const { run, view, output, review } = reviewedExport()
  view.call = { name: 'view.observe', input: { path } }
  const shown = () => executionDisplay(run).preview?.exported
  expect(shown()?.sourceRevision).toBe(4)
  view.call.input = { path: '田野 (记录 1).html' }
  expect(shown()).toBeUndefined()
  view.call.input = { path }
  review.identity.bindingVersion++
  expect(shown()).toBeUndefined()
  review.identity.bindingVersion--
  output.status = 'generated'
  expect(shown()).toBeUndefined()
  output.status = 'written'
  output.exportedRevision = output.currentRevision = 3
  expect(shown()).toBeUndefined()
  output.exportedRevision = output.currentRevision = 4
  view.requestId = 'later'
  expect(shown()).toBeUndefined()
})
