import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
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
