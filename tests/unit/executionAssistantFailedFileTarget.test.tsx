import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { ExecutionAssistant } from '../../src/renderer/workbench/ExecutionAssistant'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import { originalMessageTarget, type ConversationRecord } from '../../src/shared/workbench/conversations'
import type { ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'
import { emptyExecutionProjection } from '../../src/shared/workbench/executionEvents'
import { executionFixture, settings } from '../helpers/elementCardFixture'

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); localStorage.clear() })

it('sends the restored range after a partial run even when another workbook is now active', async () => {
  const root = 'C:/workspace'
  const original = root + '/A.xlsx', other = root + '/B.xlsx'
  const open = [original, other].map(path => ({ path, format: 'xlsx' }))
  officeFocus.setOpenFiles(open, original)
  officeFocus.updateLocation(original, { sheet: 'S1', range: 'C4' })
  officeFocus.updateLocation(other, { sheet: 'S2', range: 'D5' })
  const fixture = executionFixture()
  const initial = await fixture.api.createConversation('workspace', '数据核对')
  let recovered: ConversationRecord | undefined
  const api: ExecutionDesktopAPI = { ...fixture.execution,
    workspace: async () => ({ workspace: { workspaceId: 'workspace', rootPath: root, managed: false,
      authorization: 'user-selected', revision: 1, createdAt: 1, updatedAt: 1 }, conversations: [initial] }),
    conversations: async () => [initial],
    conversation: async (workspace, id) => recovered ?? fixture.api.conversation(workspace, id),
    timeline: async id => emptyExecutionProjection(id), edits: async () => [], subscribeEdits: () => () => {},
  }
  render(<ExecutionAssistant root={root} api={api} settingsAPI={settings()}
    captureDocuments={async () => []} prepareSend={async () => true} />)
  const composer = () => screen.getByRole('textbox', { name: '给果铃AI发消息' })
  const send = async () => {
    const button = await screen.findByRole('button', { name: '发送' })
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
  }
  await screen.findByLabelText('切换引用范围：A.xlsx，S1!C4')
  fireEvent.change(composer(), { target: { value: '核对这个单元格' } })
  await send()
  await waitFor(() => expect(composer()).toHaveValue(''))
  const first = fixture.api.send.mock.calls[0]![0]
  expect(first.fileContext?.references).toEqual([{ path: original, scope: 'range', pinned: false,
    focus: { sheet: 'S1', range: 'C4' } }])
  act(() => officeFocus.setOpenFiles(open, other))
  await screen.findByLabelText('切换引用范围：B.xlsx，S2!D5')

  // The main process restores the original turn before exposing the final conversation.
  recovered = { ...await fixture.api.draft(first), draftTarget: originalMessageTarget(first.fileContext) }
  act(() => { fixture.finish(initial.conversationId, 'run-1', { state: 'none', fields: [] }, 'partial') })
  await waitFor(() => expect(composer()).toHaveValue(first.text))
  expect(screen.getByLabelText('切换引用范围：A.xlsx，S1!C4')).toBeVisible()
  expect(screen.queryByLabelText('切换引用范围：B.xlsx，S2!D5')).toBeNull()
  await send()
  await waitFor(() => expect(fixture.api.send).toHaveBeenCalledTimes(2))
  const resent = fixture.api.send.mock.calls[1]![0]
  expect(resent.fileContext?.openFiles.find(file => file.active)?.path).toBe(other)
  expect(resent.fileContext?.references).toEqual(first.fileContext?.references)
})
