import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ExecutionTimeline } from '../../src/renderer/workbench/ExecutionTimeline'
import type { ExecutionItem } from '../../src/shared/workbench/executionEvents'
import { ExecutionTimelineReadModel } from '../../src/shared/workbench/executionTimelineReadModel'
import type { ExecutionTimelineBodyPage } from '../../src/shared/workbench/executionTimelineWindow'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const first = '第一段。\n\n第二段。\n\n```js\nconst x = 1\n```\n\n保留末段。'
const second = '第二条回复。'
function fixture(reply = first, blob = second) {
  const user = userEvent.setup({ writeToClipboard: false })
  // userEvent installs its own JSDOM clipboard. Only the callback is exercised.
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  const items: ExecutionItem[] = [reply, blob].map((text, index) => ({
    taskId: 'task', runId: 'run', itemId: String(index), source: 'builtin', type: 'text', time: index, sequence: index + 1,
    data: { status: 'completed' }, content: index === 0 ? [{ kind: 'text', text }] : [
      { kind: 'blob', ref: { id: 'b'.repeat(64), bytes: 18, mime: 'text/plain;charset=utf-8' } },
    ],
  }))
  const reader = new ExecutionTimelineReadModel({ conversationId: 'copy', cursor: 2, items })
  const readBody = vi.fn(async (input: Parameters<typeof reader.readBody>[0]) => reader.readBody(input))
  render(<ExecutionTimeline window={{ page: reader.entryPage(), readBody,
    readPage: async input => reader.entryPage(input), readGroup: async input => reader.groupPage(input) }}
    readBlob={async () => blob} />)
  return { user, write, readBody, reader }
}

it('keeps keyboard copies complete and confirms only the latest copied reply', async () => {
  const { user, write } = fixture()
  await user.click(screen.getByRole('button', { name: /读取完整内容/ }))
  const [a, b] = screen.getAllByRole('button', { name: '复制内容' })
  const code = screen.getByRole('button', { name: '复制代码' })
  await user.tab()
  expect(code).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(write).toHaveBeenCalledWith('const x = 1')
  expect(code.parentElement).toHaveTextContent('已复制')
  await user.tab()
  expect(a).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(write).toHaveBeenCalledWith(first)
  expect(a.parentElement).toHaveTextContent('已复制')
  expect(code.parentElement).not.toHaveTextContent('已复制')
  await user.tab()
  expect(b).toHaveFocus()
  await user.keyboard(' ')
  expect(write).toHaveBeenLastCalledWith(second)
  expect(b.parentElement).toHaveTextContent('已复制')
  expect(a.parentElement).not.toHaveTextContent('已复制')
  write.mockRejectedValueOnce(new Error('模拟写入失败'))
  await user.keyboard('{Enter}')
  expect(screen.getByRole('alert')).toHaveTextContent('复制失败')
  expect(screen.queryByText('已复制')).toBeNull()
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(b.parentElement).toHaveTextContent('已复制')
})

it('copies only the selected complete code across the page boundary and keeps the whole reply available', async () => {
  const script = 'function 记录() {\n\tconst names = [\n' + '\t\t"<b>&amp; **原文**</b>",\n'.repeat(530) + '\t]\n\n\treturn names\n}'
  const data = '[\n  {"名称":"甲"}\n]'
  const reply = ['先运行脚本。', '```js\n' + script + '\n```', '再准备数据。', '~~~json\n' + data + '\n~~~', '末段说明。'].join('\n\n')
  const { user, write, readBody } = fixture(reply)
  const expand = screen.getByRole('button', { name: /继续读取内容/ })
  expect(document.querySelector('pre>code')!.textContent!.length).toBeLessThan(script.length)
  expect(readBody).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: '复制代码' }))
  expect(write).toHaveBeenLastCalledWith(script)
  await user.click(expand)
  const blocks = await screen.findAllByRole('button', { name: '复制代码' })
  await user.click(blocks[1]!)
  expect(write).toHaveBeenLastCalledWith(data)
  expect(blocks[0]!.parentElement).not.toHaveTextContent('已复制')
  await user.click(screen.getAllByRole('button', { name: '复制内容' })[0]!)
  expect(write).toHaveBeenLastCalledWith(reply)
})

it('copies the full expanded blob and never writes an unfinished fence or a failed read', async () => {
  const code = 'const text = "' + '长行'.repeat(6400) + '"'
  const { user, write, readBody } = fixture('```js\n' + code, '开头\n\n```js\n' + code + '\n```\n结尾')
  const unfinished = screen.getByRole('button', { name: '复制代码' })
  readBody.mockRejectedValueOnce(new Error('未读取'))
  await user.click(unfinished)
  expect(screen.getByRole('alert')).toHaveTextContent('复制失败')
  await user.click(unfinished)
  expect(write).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: /读取完整内容/ }))
  await user.click(screen.getAllByRole('button', { name: '复制代码' })[1]!)
  expect(write).toHaveBeenCalledExactlyOnceWith(code)
})

it('does not overwrite a later copy of an expanded reply when an earlier full read finishes', async () => {
  const { user, write, readBody, reader } = fixture()
  await user.click(screen.getByRole('button', { name: /读取完整内容/ }))
  const [a, b] = screen.getAllByRole('button', { name: '复制内容' })
  let finish!: (page: ExecutionTimelineBodyPage) => void
  readBody.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await user.click(a)
  expect(readBody).toHaveBeenCalledOnce()
  await user.click(b)
  expect(write).toHaveBeenCalledWith(second)
  await act(async () => finish(reader.readBody(readBody.mock.calls[0][0])))
  expect(write).toHaveBeenCalledOnce()
  expect(b.parentElement).toHaveTextContent('已复制')
  expect(a.parentElement).not.toHaveTextContent('已复制')
})
