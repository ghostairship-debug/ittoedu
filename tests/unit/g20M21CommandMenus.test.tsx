import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useContextMenu } from '../../src/renderer/editing/commands/CommandMenu'
import { createDocumentBlock, documentBlockMenu } from '../../src/renderer/document/documentBlockCommands'
import { GlxSurface } from '../../src/renderer/glx/GlxSurface'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { createNamedSelectionFixture } from '../helpers/g20NamedSelectionFixture'

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('M21 offers one set of block commands and keeps unavailable items in place with the reason', () => {
  const first = createDocumentBlock('paragraph', () => 'first')
  const second = createDocumentBlock('paragraph', () => 'second')
  const port = { blockId: first.id, content: { blocks: [first, second] }, apply: vi.fn(), onError: vi.fn() }
  const items = documentBlockMenu(port)
  expect(new Set(items.map(item => item.id)).size).toBe(items.length)
  expect(items.filter(item => item.group === '段落' || item.group === '排序').map(item => item.label))
    .toEqual(['复制段落', '删除段落', '上移段落', '下移段落'])
  expect(items.find(item => item.id === 'move-up')?.disabledReason).toBe('已在顶部')
  expect(items.find(item => item.id === 'move-down')?.disabledReason).toBeFalsy()
  const locked = documentBlockMenu({ ...port, disabledReason: '原稿只读' })
  expect(locked.map(item => item.id)).toEqual(items.map(item => item.id))
  expect(locked.every(item => item.disabledReason === '原稿只读')).toBe(true)
  const captured = documentBlockMenu({ ...port, readContent: () => ({ blocks: [second] }) })
  captured.find(item => item.id === 'delete')!.run()
  expect(port.onError).toHaveBeenCalledWith('段落已变化，请重新选择')
  expect(port.apply).not.toHaveBeenCalled()
})

it('M21 right-click menu: unavailable items show why and do nothing; others run once and close the menu', () => {
  const run = vi.fn(), blocked = vi.fn()
  function Harness() {
    const menu = useContextMenu()
    return <>
      <button type="button" onContextMenu={event => { event.preventDefault(); menu.open({ x: 40, y: 40 }, '测试菜单', [
        { id: 'a', label: '可以', shortcut: 'Ctrl+K', run },
        { id: 'b', label: '不可以', group: 'other', run: blocked, disabledReason: '现在不行' },
      ]) }}>目标</button>
      {menu.element}
    </>
  }
  render(<Harness />)
  fireEvent.contextMenu(screen.getByRole('button', { name: '目标' }))
  const menu = screen.getByRole('menu', { name: '测试菜单' })
  const unavailable = within(menu).getByRole('menuitem', { name: '不可以' })
  expect(unavailable.getAttribute('aria-disabled')).toBe('true')
  expect(within(menu).getByText('现在不行')).toBeTruthy()
  fireEvent.click(unavailable)
  expect(blocked).not.toHaveBeenCalled()
  // Arrow keys move between the items, disabled ones included so their reason can be read.
  expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: '可以' }))
  fireEvent.keyDown(menu, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(unavailable)
  fireEvent.click(within(menu).getByRole('menuitem', { name: '可以' }))
  expect(run).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('menu')).toBeNull()
  fireEvent.contextMenu(screen.getByRole('button', { name: '目标' }))
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
})

it('M21 binds GLX layer and selection tools only to the current visible objects', async () => {
  const project = modelToProjectData(createNamedSelectionFixture())
  const onEdit = vi.fn(async () => {}), onOpen = vi.fn()
  const draw = (selected: string[]) => <GlxSurface project={project} pageId="start" stateId="a"
    preview={false} selected={selected} onSelect={vi.fn()} onOpen={onOpen} onEdit={onEdit}
    onError={message => { throw new Error(message) }} renderFile={path => path} />
  const { rerender } = render(draw(['first']))
  const tools = within(screen.getByRole('group', { name: '画布工具' }))
  const click = (name: string) => fireEvent.click(tools.getByRole('button', { name }))
  click('编辑原件')
  expect(onOpen).toHaveBeenCalledExactlyOnceWith('first.html')
  expect(tools.queryByRole('button', { name: '组合' })).toBeNull()
  click('置于底层')
  expect(onEdit).not.toHaveBeenCalled()
  await act(async () => { click('置于顶层') })
  expect(onEdit).toHaveBeenCalledExactlyOnceWith([
    { op: 'block.move', blockId: 'first', x: 100, y: 100, z: 2 },
    { op: 'block.move', blockId: 'second', x: 400, y: 100, z: 0 },
  ])
  rerender(draw(['first', 'common']))
  expect(tools.queryByRole('button', { name: '编辑原件' })).toBeNull()
  await act(async () => { click('组合') })
  expect(onEdit).toHaveBeenLastCalledWith([{ op: 'block.group', groupId: expect.any(String), blockIds: ['first', 'common'] }])
  rerender(draw(['common']))
  await act(async () => { click('移出画布') })
  expect(onEdit).toHaveBeenLastCalledWith([{ op: 'block.remove', blockId: 'common' }])
  rerender(draw(['second']))
  expect(tools.queryByRole('button', { name: '移出画布' })).toBeNull()
  expect(tools.queryByRole('button', { name: '编辑原件' })).toBeNull()
})
