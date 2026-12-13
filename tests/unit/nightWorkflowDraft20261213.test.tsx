import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WorkflowStudio from '../../src/renderer/workbench/studio/WorkflowStudio'
import { template } from '../../src/renderer/workbench/studio/board'

const workspaceId = 'workflow-draft-fixture', key = 'guoling.studio.v1:' + workspaceId
const open = () => render(<WorkflowStudio workspaceId={workspaceId} draft="" route="test" openSections={['board']}
  onClose={vi.fn()} onRun={vi.fn()}/>)

beforeEach(() => {
  localStorage.setItem(key, JSON.stringify({ active: 'a', items: [{ id: 'a', board: template('blank') }] }))
})
afterEach(() => { cleanup(); localStorage.removeItem(key) })

it('retains edits made while reading a workflow import, including after a reopen', async () => {
  const view = open()
  let finish!: (text: string) => void
  const pending = new Promise<string>(resolve => { finish = resolve })
  const input = view.container.querySelector('input[type=file]')!
  fireEvent.change(input, { target: { files: [{ size: 100, text: () => pending }] } })
  fireEvent.change(view.getByLabelText('流程名称'), { target: { value: '正在编辑的草稿' } })
  const imported = template('blank')
  imported.plan.name = '导入副本'
  await act(async () => { finish(JSON.stringify(imported)); await pending })
  expect(view.getByLabelText('流程名称')).toHaveValue('导入副本')
  view.unmount()
  const restored = open()
  fireEvent.change(restored.getByLabelText('选择工作流'), { target: { value: 'a' } })
  expect(restored.getByLabelText('流程名称')).toHaveValue('正在编辑的草稿')
}, 30000)

it('preserves redo when automatic layout only refits the existing node positions', () => {
  const view = open()
  fireEvent.change(view.getByLabelText('流程名称'), { target: { value: '待恢复' } })
  fireEvent.click(view.getByTitle('撤销'))
  fireEvent.click(view.getByTitle('自动排列'))
  expect(view.getByTitle('重做')).toBeEnabled()
  fireEvent.click(view.getByTitle('重做'))
  expect(view.getByLabelText('流程名称')).toHaveValue('待恢复')
}, 30000)
