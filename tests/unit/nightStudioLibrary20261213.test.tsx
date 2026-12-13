import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StudioLibrary } from '../../src/renderer/workbench/studio/StudioLibrary'
import { blankEntry, libraryKey, readLibrary, updateLibrary } from '../../src/renderer/workbench/studio/studioLibraryStore'

const workspaceId = 'night-studio-library'
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const select = (name: string) => fireEvent.click(screen.getByLabelText('选择 ' + name))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

afterEach(() => {
  cleanup()
  localStorage.removeItem(libraryKey(workspaceId))
})

it('keeps an incoming file from replacing a different editor while the file is loading', async () => {
  const original = { ...blankEntry(), title: '已存资料', text: '原文' }
  await updateLibrary(workspaceId, undefined, original)
  render(<StudioLibrary workspaceId={workspaceId} onInsert={vi.fn()} />)
  let finish!: (bytes: ArrayBuffer) => void
  const reading = new Promise<ArrayBuffer>(resolve => { finish = resolve })
  const file = { name: '新资料.md', size: 3, arrayBuffer: () => reading }
  fireEvent.change(screen.getByLabelText('选择文本文件'), { target: { files: [file] } })
  click('编辑 已存资料')
  expect(screen.queryByLabelText('条目内容')).toBeNull()
  finish(new TextEncoder().encode('新').buffer)
  expect(await screen.findByLabelText('条目内容')).toHaveValue('新')
  click('取消')
  click('编辑 已存资料')
  expect(screen.getByLabelText('条目内容')).toHaveValue('原文')
  expect(readLibrary(workspaceId)).toEqual([original])
})

it('retains shared fields while in use without leaking them into a new selection', async () => {
  for (const title of ['介绍', '核对', '改写']) {
    await updateLibrary(workspaceId, undefined, { ...blankEntry(), kind: 'template', title, text: title + '{{客户}}' })
  }
  const onInsert = vi.fn()
  render(<StudioLibrary workspaceId={workspaceId} onInsert={onInsert} />)
  select('介绍')
  select('核对')
  change('客户', '甲公司')
  change('搜索项目资料', '改写')
  click('移除 介绍')
  expect(screen.getByLabelText('即将插入的内容')).toHaveValue('【操作模板 · 核对】\n核对甲公司')
  click('移除 核对')
  select('改写')
  click('插入助手草稿')
  expect(onInsert).toHaveBeenCalledExactlyOnceWith('【操作模板 · 改写】\n改写{{客户}}')
})

it('tracks the last template using a value even while the preview exceeds its field limit', async () => {
  const many = Array.from({ length: 257 }, (_, index) => '{{参数' + index + '}}').join('')
  for (const [title, text] of [['介绍', '介绍{{客户}}'], ['批量', many], ['改写', '改写{{客户}}']]) {
    await updateLibrary(workspaceId, undefined, { ...blankEntry(), kind: 'template', title, text })
  }
  const onInsert = vi.fn()
  render(<StudioLibrary workspaceId={workspaceId} onInsert={onInsert} />)
  select('介绍')
  change('客户', '甲公司')
  select('批量')
  expect(screen.getByRole('alert')).toHaveTextContent('超过 256 个参数')
  click('上移 批量')
  click('移除 批量')
  expect(screen.getByLabelText('客户')).toHaveValue('甲公司')
  select('批量')
  click('移除 介绍')
  select('改写')
  click('移除 批量')
  click('插入助手草稿')
  expect(onInsert).toHaveBeenCalledExactlyOnceWith('【操作模板 · 改写】\n改写{{客户}}')
})

it('reports only the latest insertion result when the assistant becomes unavailable and recovers', async () => {
  await updateLibrary(workspaceId, undefined, { ...blankEntry(), title: '资料', text: '原文' })
  const onInsert = vi.fn()
  render(<StudioLibrary workspaceId={workspaceId} onInsert={onInsert} />)
  select('资料')
  click('插入助手草稿')
  onInsert.mockImplementationOnce(() => { throw new Error('当前会话暂时无法插入') })
  click('插入助手草稿')
  expect(screen.getByRole('alert')).toHaveTextContent('当前会话暂时无法插入')
  expect(screen.queryByRole('status')).toBeNull()
  click('插入助手草稿')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('已插入助手草稿')
})
