// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProject } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxInspector } from '../../src/renderer/glx/GlxInspector'

afterEach(cleanup)

const button = (name: string) => screen.getByRole('button', { name })
const change = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } })

function mount(selected = ['a'], image = false) {
  const session = new ProjectEditSession(parseProject({
    manifest: { schemaVersion: 2, projectId: 'work', title: '月报', entry: 'index.html' },
    deck: { pages: ['one', 'two', 'three'].map(id => ({ id, title: id, path: 'index.html', width: 960, height: 540 })),
      toc: [{ pageIds: ['one', 'two', 'three'] }], background: { image: 'logo.svg' } },
    files: { 'index.html': '首页', 'a.html': '标题', 'b.html': '正文', 'logo.svg': '<svg/>' },
    canvas: { blocks: ['a', 'b', 'c'].map((id, i) => ({ id, pageId: 'one', path: id === 'a' ? image ? 'logo.svg' : 'a.html' : 'b.html',
      ...(image && id === 'a' && { image: { fit: 'cover', focusX: .35 }, rotation: 15, outlets: [{ id: 'open', pageId: 'two' }] }),
      locked: id === 'c', frame: { x: i * 250, y: 30, w: 200, h: 120, z: i }, opacity: id === 'b' ? 0.4 : 1 })),
      states: [], cameras: [{ id: 'm', pageId: 'one', name: '镜头一', viewport: { x: 0, y: 24, w: 600, h: 300 } }] },
    bindings: { links: [] },
  }))
  const error = vi.fn(), demo = vi.fn()
  function Inspector() {
    const [ids, select] = useState(selected)
    const [revision, update] = useState(session.revision)
    return <GlxInspector pageId="one" selected={ids} project={session.snapshot()} onSelect={select}
      selectedPages={['one', 'three']} onOpen={vi.fn()} onState={vi.fn()} onCamera={vi.fn()} onDemonstrate={demo}
      onError={error} onEdit={async operations => {
        update(session.edit({ operationId: 'change-' + revision, expectedRevision: revision, operations }).revision)
      }} />
  }
  render(<Inspector />)
  const act = async (fn: () => void) => {
    const before = session.revision
    fn()
    await waitFor(() => {
      expect(error).not.toHaveBeenCalled()
      expect(session.revision).toBe(before + 1)
      expect(screen.getByRole('group', { name: '画布检查器' })).toBeEnabled()
    })
  }
  return { project: () => session.snapshot(), demo, apply: (name: string) => act(() => fireEvent.click(button(name))), act }
}

it('moves only unlocked members as a single selection and edits mixed opacity without overwriting the originals', async () => {
  const { project, apply, demo } = mount(['a', 'b', 'c'])
  expect(screen.getByText(/可改 2 项.*跳过 1 项/)).toBeInTheDocument()
  expect(screen.getByLabelText('不透明度')).toHaveAttribute('placeholder', '混合')
  change('选区X', '45')
  change('选区Y', '50')
  await apply('应用选区位置与尺寸')
  expect(project().canvas.blocks.map(b => [b.frame.x, b.frame.y])).toEqual([[45, 50], [295, 50], [500, 30]])
  change('不透明度', '70')
  await apply('应用旋转与不透明度')
  expect(project().canvas.blocks.map(b => b.opacity)).toEqual([.7, .7, 1])
  fireEvent.click(button('3 · a.html'))
  fireEvent.click(button('用这次调整作示范'))
  expect(demo).toHaveBeenCalledWith('a')
  fireEvent.click(screen.getByText(/手动调整 · 恢复单项/))
  await apply('恢复X')
  expect(project().canvas.blocks[0]).toMatchObject({ frame: { x: 0, y: 50 }, adjusted: { y: 30 } })
  expect(project().files).toMatchObject({ 'a.html': '标题', 'b.html': '正文' })
})

it('translates and rotates a selection around its new center in one edit', async () => {
  const { project, apply } = mount(['a', 'b'])
  change('选区X', '45')
  change('选区Y', '180')
  change('整体旋转', '90')
  await apply('应用选区位置与尺寸')
  const [a, b] = project().canvas.blocks
  expect([a.rotation, b.rotation]).toEqual([90, 90])
  expect(a.frame.x).toBeCloseTo(170)
  expect(b.frame.x).toBeCloseTo(170)
  expect(a.frame.y).toBeCloseTo(55)
  expect(b.frame.y).toBeCloseTo(305)
})

it('keeps layer search through a reorder and separates editing visibility from reader visibility', async () => {
  const { project, apply, act } = mount()
  change('搜索图层', 'a.html')
  await apply('上移一层')
  expect(screen.getByLabelText('搜索图层')).toHaveValue('a.html')
  fireEvent.click(screen.getByTitle('重命名图层 2'))
  change('图层名称', '月报标题')
  await apply('确定')
  expect(button('2 · 月报标题')).toHaveAttribute('title', 'a.html')
  await act(() => fireEvent.click(screen.getByTitle('仅编辑时隐藏图层 2')))
  expect(project().canvas.blocks[0].hidden).toBe(true)
  expect(project().canvas.blocks[0].initiallyHidden).toBeUndefined()
  await apply('显示')
  await act(() => change('读者初始显示', 'hide'))
  expect(project().canvas.blocks[0]).toMatchObject({ hidden: false, initiallyHidden: true })
})

it('keeps pending positions when reordering and pending color when choosing a background image', async () => {
  const { project, apply, act } = mount()
  change('对象X', '91')
  await apply('上移一层')
  expect(project().canvas.blocks[0].frame).toMatchObject({ x: 91, y: 30, z: 1 })
  fireEvent.click(button('页面'))
  change('背景颜色', '#acfed5')
  await act(() => change('背景图片', 'logo.svg'))
  expect(project().deck.pages[0].background).toEqual({ color: '#acfed5', image: 'logo.svg' })
})

it('applies page sizing to selected pages, fits cameras, and restores global coverage from an excluded page', async () => {
  const { project, act, apply } = mount()
  await act(() => change('所在层', 'front'))
  await apply('排除选页')
  expect(project().canvas.blocks[0].global).toEqual({ layer: 'front', mode: 'except', pageIds: ['one', 'three'] })
  fireEvent.click(screen.getByText(/本页未启用的全局项/))
  await apply('a.html本页启用')
  expect(project().canvas.blocks[0].global?.pageIds).toEqual(['three'])
  fireEvent.click(button('页面'))
  change('画幅范围', 'selection')
  change('画幅宽', '480')
  change('画幅高', '270')
  change('画幅变更方式', 'scale')
  await apply('应用画幅')
  expect(project().deck.pages.map(p => p.width)).toEqual([480, 960, 480])
  expect(project().canvas.blocks.map(b => b.frame.w)).toEqual([200, 100, 100])
  expect(project().canvas.cameras[0].viewport).toMatchObject({ w: 300, h: 150 })
  change('背景颜色', '#acfed5')
  await apply('应用底色')
  expect(project().deck.pages[0].background).toEqual({ color: '#acfed5' })
  expect(project().deck.background?.image).toBe('logo.svg')
  await apply('继承底色')
  expect(project().deck.pages[0].background).toBeUndefined()
})

it('retains image presentation and outlet targets on a new reference without surfacing named states for a new page', async () => {
  const { project, apply } = mount(['a'], true)
  expect(screen.queryByRole('button', { name: '新增状态' })).toBeNull()
  await apply('共享引用')
  const { blocks } = project().canvas
  expect(blocks[3]).toMatchObject({ path: 'logo.svg', rotation: 15, shared: true,
    image: { fit: 'cover', focusX: .35 }, outlets: [{ id: 'open', pageId: 'two' }] })
  expect(blocks[3].id).not.toBe(blocks[0].id)
  expect(screen.getByText('共享内容 · 修改原件影响 2 处')).toBeInTheDocument()
})
