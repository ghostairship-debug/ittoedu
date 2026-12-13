import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StudioSchedule } from '../../src/renderer/workbench/studio/StudioSchedule'
import { addStudioTask, readStudioTasks, scheduleKey } from '../../src/renderer/workbench/studio/studioScheduleStore'
import type { ExecutionDesktopAPI } from '../../src/shared/workbench/executionDesktop'

const workspaceId = 'night-schedule'
const oldLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
const api = {} as ExecutionDesktopAPI
const add = (hour: number) => addStudioTask(workspaceId, +new Date(2099, 0, 3, hour, 15),
  'daily', '汇总项目进展', { route: 'fixture', model: '本地夹具' })
const open = () => render(<StudioSchedule workspaceId={workspaceId} api={api} settingsAPI={undefined} onCreated={vi.fn()} />)

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (_key: string, action: () => unknown) => action(),
  } })
})
afterEach(() => {
  cleanup()
  localStorage.removeItem(scheduleKey(workspaceId))
  if (oldLocks) Object.defineProperty(navigator, 'locks', oldLocks)
  else Reflect.deleteProperty(navigator, 'locks')
})

it('keeps two otherwise identical schedules distinguishable after pause and reopen', async () => {
  const user = userEvent.setup()
  await add(10)
  await add(17)
  const panel = open()
  for (const button of screen.getAllByRole('button', { name: '暂停' })) await user.click(button)
  panel.unmount()
  open()
  const cards = screen.getAllByRole('article')
  expect(cards).toHaveLength(2)
  for (const [index, clock] of ['17:15', '10:15'].entries()) {
    expect(cards[index]).toHaveTextContent('已暂停')
    expect(cards[index]).toHaveTextContent(clock)
  }
  await user.click(within(cards[1]).getByRole('button', { name: '删除' }))
  await user.click(within(cards[1]).getByRole('button', { name: '确认删除计划' }))
  expect(readStudioTasks(workspaceId).map(task => task.next)).toEqual([+new Date(2099, 0, 3, 17, 15)])
})

it('does not confirm deletion on a repeated Enter and lets Escape cancel the confirmation', async () => {
  const user = userEvent.setup()
  await add(10)
  open()
  screen.getByRole('button', { name: '删除' }).focus()
  await user.keyboard('{Enter>2/}')
  expect(readStudioTasks(workspaceId)).toHaveLength(1)
  const remove = screen.getByRole('button', { name: '删除' })
  remove.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('button', { name: '取消' })).toHaveFocus()
  await user.tab({ shift: true })
  expect(screen.getByRole('button', { name: '确认删除计划' })).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: '删除' })).toHaveFocus()
  expect(readStudioTasks(workspaceId)).toHaveLength(1)
})
