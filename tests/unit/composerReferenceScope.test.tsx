import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { ExecutionDesktopAPI, ExecutionDocumentReference, ExecutionSubmissionRecord } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { executionFixture, settings } from '../helpers/elementCardFixture'

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); localStorage.clear() })

async function restore(draft: Pick<ExecutionSubmissionRecord, 'documents' | 'fileContext'>, foreground: ExecutionDocumentReference[] = []) {
  const fixture = executionFixture()
  fixture.control.next = 'queued'
  const first = await fixture.api.createConversation('workspace', '原会话')
  const other = await fixture.api.createConversation('workspace', '另一会话')
  const records = new Map([[first.conversationId, first], [other.conversationId, other]])
  const conversations = async () => [...records.values()]
  const message = '按原稿修改'
  fixture.submissions.push({ ...draft, text: message, attachments: [], submissionId: crypto.randomUUID(), state: 'queued',
    mode: 'queue', conversationId: first.conversationId, workspaceId: 'workspace', createdAt: 1, updatedAt: 1, position: 1,
    model: { provider: 'fixture', model: 'fixture-model', accountId: 'account', billing: 'token-plan' } })
  const api: ExecutionDesktopAPI = { ...fixture.execution, conversations,
    conversation: async (_, id) => records.get(id) ?? null,
    draft: async input => {
      const record = { ...await fixture.api.draft(input), draftTarget: structuredClone(input.draftTarget) }
      records.set(input.conversationId, record)
      return record
    },
    workspace: async () => ({ workspace: { workspaceId: 'workspace', rootPath: 'C:/workspace', managed: false,
      authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }, conversations: await conversations() }),
    timeline: async id => emptyExecutionProjection(id), edits: async () => [], subscribeEdits: () => () => {},
    submissions: async ({ conversationId }) => structuredClone(fixture.submissions.filter(item => item.conversationId === conversationId)),
  }
  render(<ExecutionAssistant root="C:/workspace" api={api} settingsAPI={settings()}
    captureDocuments={async () => foreground} prepareSend={async () => true} />)
  fireEvent.click(await screen.findByRole('button', { name: '撤回编辑' }))
  await screen.findByDisplayValue(message)
  const side = within(screen.getByRole('complementary', { name: '会话列表' }))
  fireEvent.click(side.getByRole('button', { name: other.title }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '给果铃AI发消息' })).toHaveValue(''))
  fireEvent.click(side.getByRole('button', { name: first.title }))
  await screen.findByDisplayValue(message)
  return async () => {
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitFor(() => expect(fixture.api.send).toHaveBeenCalledOnce())
    return fixture.api.send.mock.calls[0]![0]
  }
}

function choose(label: RegExp, scope: string) {
  const chip = screen.getByLabelText(label)
  fireEvent.click(chip)
  fireEvent.click(within(chip.closest('details')!).getByRole('button', { name: scope }))
}

it('switches the restored GLX chip to its own whole work while another project is active', async () => {
  const block = { kind: 'course-instance' as const, surfaceId: 'page', instanceId: 'block' }
  const original = { documentId: 'A', epoch: 'a', revision: 3, pinned: false, displayLabel: '原内容块',
    glxSelection: { pageId: 'page', blockIds: ['block'] }, selection: [block], writable: [block] }
  const send = await restore({ documents: [original] }, [
    { documentId: 'B', epoch: 'b', revision: 1, writable: [{ kind: 'document' }] },
  ])
  choose(/切换引用范围：.*内容块「block」/, '全作')
  const request = await send()
  expect(request.documents).toEqual([{ ...original, selection: undefined, referenceId: 'A:file', displayLabel: '全作' }])
})

it('sends a newly selected range in place of the withdrawn sheet when returning to a chat', async () => {
  const path = 'C:/workspace/scores.xlsx'
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], path)
  officeFocus.updateLocation(path, { sheet: 'S2', range: 'C4' })
  const send = await restore({ documents: [], fileContext: { openFiles: [], references: [
    { path, scope: 'sheet', focus: { sheet: 'S1' }, pinned: false },
  ] } })
  choose(/切换引用范围：scores.xlsx，工作表 · S1/, '所选单元格')
  const request = await send()
  expect(request.fileContext?.references).toEqual([{ path, scope: 'range', focus: { sheet: 'S2', range: 'C4' }, pinned: false }])
})

it('keeps only the newly pinned workbook when the original sheet is no longer active', async () => {
  const path = 'C:/workspace/scores.xlsx'
  const active = 'C:/workspace/other.xlsx'
  officeFocus.setOpenFiles([{ path: active, format: 'xlsx' }], active)
  const send = await restore({ documents: [], fileContext: { openFiles: [], references: [
    { path, scope: 'sheet', focus: { sheet: 'S1' }, pinned: false },
  ] } })
  fireEvent.click(screen.getByRole('button', { name: '固定 scores.xlsx' }))
  choose(/切换引用范围：scores.xlsx，工作表 · S1/, '整个工作簿')
  const request = await send()
  expect(request.fileContext?.references).toEqual([{ path, scope: 'file', pinned: true }])
})
