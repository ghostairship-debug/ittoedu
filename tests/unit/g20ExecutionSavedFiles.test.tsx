import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import type { ExecutionItem } from '../../src/shared/workbench/executionEvents'

afterEach(cleanup)

function receipt(index: number, targetLabel?: string, documentName = '观察记录.txt'): ExecutionItem {
  return {
    taskId: 'task', runId: 'run', itemId: `save-${index}`, source: 'builtin', type: 'tool',
    time: index, sequence: index + 1, content: [],
    data: { toolName: 'file.write', status: 'completed', saveStatus: 'saved', targetLabel, documentName },
  }
}

it('shows only the distinguishing folders for namesakes and opens the original receipt', () => {
  const open = vi.fn()
  const items = [
    receipt(0, '本周/甲组/记录/观察记录.txt'),
    receipt(1, '本周/乙组/记录/观察记录.txt'),
    receipt(2, '本周/乙组/参考.txt', '参考.txt'),
  ]
  render(<ExecutionTimeline projection={{ conversationId: 'class', cursor: items.length, items }} onOpenSavedFile={open} />)
  expect(screen.getByRole('button', { name: '打开文件：甲组 / 记录 / 观察记录.txt' })).toHaveAttribute('title', '本周/甲组/记录/观察记录.txt')
  expect(screen.getByRole('button', { name: '打开文件：参考.txt' })).toHaveAttribute('title', '本周/乙组/参考.txt')
  fireEvent.click(screen.getByRole('button', { name: '打开文件：乙组 / 记录 / 观察记录.txt' }))
  expect(open).toHaveBeenCalledExactlyOnceWith('run', 'save-1')
})

it('keeps repeated saves to one location concise and does not invent a directory for old receipts', () => {
  const items = [receipt(0, '甲组/观察记录.txt'), receipt(1, '甲组/观察记录.txt'), receipt(2)]
  render(<ExecutionTimeline projection={{ conversationId: 'class', cursor: items.length, items }} onOpenSavedFile={vi.fn()} />)
  const buttons = screen.getAllByRole('button', { name: '打开文件：观察记录.txt' })
  expect(buttons.map(button => button.title)).toEqual(['甲组/观察记录.txt', '甲组/观察记录.txt', '观察记录.txt'])
})
