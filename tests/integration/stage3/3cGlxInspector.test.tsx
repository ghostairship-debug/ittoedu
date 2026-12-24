// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { prepareProjectEdit, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { GlxInspector } from '../../../src/renderer/glx/GlxInspector'
import { useGlxScene } from '../../../src/renderer/glx/useGlxScene'

afterEach(cleanup)

function fixture() {
  let model = parseProject({
    manifest: { schemaVersion: 2, projectId: 'p', title: '作品', entry: 'index.html', media: ['示例.mp4'] },
    deck: { pages: [{ id: 'page', title: '首页', path: 'index.html', width: 1200, height: 640 }], toc: [{ pageIds: ['page'] }] },
    canvas: {
      blocks: [{ id: 'a', pageId: 'page', path: 'a.html', frame: { x: 40, y: 150, w: 260, h: 100, z: 1 } }],
      cameras: [{ id: 'wide', name: '起始', pageId: 'page', viewport: { x: 0, y: 0, w: 1000, h: 600 } }],
      states: [{ id: 'before', pageId: 'page', name: '原始', initial: true, visibleBlockIds: ['a'] }],
    },
    bindings: { links: [] },
    files: { 'index.html': '<p>首页</p>', 'a.html': '<p>甲</p>', 'b.html': '<p>乙</p>', 'theme.css': 'p{color:red}' },
  })
  const edits: ProjectEditInput['operations'][] = []
  const open = vi.fn(), error = vi.fn()
  function Page() {
    const [project, update] = useState(model)
    const [selection, select] = useState(['a'])
    const [cameraId, camera] = useState<string>()
    const { stateId, scene, showAllLayers, onAllLayers } = useGlxScene(project, 'page', false)
    return <GlxInspector project={project} pageId="page" selected={selection} onSelect={select} onOpen={open}
      onEdit={async operations => {
        const revision = edits.length
        model = prepareProjectEdit(model, revision, { operationId: 'op' + revision, expectedRevision: revision, operations }).next
        edits.push(operations)
        update(model)
      }}
      cameraId={cameraId} onCamera={camera} stateId={stateId} onState={scene}
      showAllLayers={showAllLayers} onAllLayers={onAllLayers} onError={error} />
  }
  render(<Page />)
  async function apply(name: string) {
    const revision = edits.length
    fireEvent.click(screen.getByRole('button', { name }))
    await waitFor(() => {
      expect(error).not.toHaveBeenCalled()
      expect(edits.length).toBe(revision + 1)
      expect(screen.getByRole('group', { name: '画布检查器' })).toBeEnabled()
    })
  }
  return { apply, edits, open, current: () => model }
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('edits a playback range per reference, keeping the original and sibling independently available', async () => {
  const { apply, current } = fixture()
  expect(screen.queryByRole('form', { name: '播放片段' })).toBeNull()
  enter('工程原件', '示例.mp4')
  await apply('放到本页')
  enter('入点（秒）', '0.5')
  enter('出点（秒）', '2.25')
  await apply('应用裁剪')
  await apply('共享引用')
  const clip = { start: .5, end: 2.25 }
  expect(current().canvas.blocks.slice(1).map(b => b.clip)).toEqual([clip, clip])
  enter('出点（秒）', '')
  await apply('应用裁剪')
  expect(current().canvas.blocks[2].clip).toEqual({ start: .5 })
  await apply('清除裁剪')
  expect(current().canvas.blocks[1].clip).toEqual(clip)
  expect(current().canvas.blocks[2].clip).toBeUndefined()
  expect(screen.getByLabelText('入点（秒）')).toHaveDisplayValue('0')
  expect(current().manifest.media).toEqual(['示例.mp4'])
})

it('places a stored source in the visible state and makes linked and private copies as single edits', async () => {
  const { apply, open, current, edits } = fixture()
  enter('工程原件', 'theme.css')
  click('打开原件')
  expect(open).toHaveBeenCalledWith('theme.css')
  expect(screen.getByRole('button', { name: '放到本页' })).toBeDisabled()
  enter('工程原件', 'b.html')
  await apply('放到本页')
  const b = current().canvas.blocks[1]
  expect(b.path).toBe('b.html')
  expect(current().canvas.states[0].visibleBlockIds).toContain(b.id)
  enter('对象X', '126')
  enter('对象宽', '320')
  await apply('应用位置和尺寸')
  expect(current().canvas.blocks[1].frame).toMatchObject({ x: 126, w: 320 })
  expect(edits[1].map(op => op.op)).toEqual(['block.move', 'block.resize'])
  await apply('共享引用')
  expect(current().canvas.blocks[2]).toMatchObject({ shared: true, path: 'b.html' })
  await apply('新增独立副本')
  const copy = current().canvas.blocks[3]
  expect(copy).toMatchObject({ shared: false, path: 'b-copy.html' })
  expect(current().files[copy.path]).toBe('<p>乙</p>')
  expect(current().canvas.states[0].visibleBlockIds).toContain(copy.id)
  expect(screen.getByRole('button', { name: '共享引用' })).toBeDisabled()
})

it('复制步骤沿用原对象，选择本步独立副本后原位替换并继续用检查器编辑', async () => {
  const { apply, current, open, edits } = fixture()
  await apply('复制状态 原始')
  expect(screen.getByRole('button', { name: '原始 副本' })).toHaveAttribute('aria-pressed', 'true')
  expect(current().canvas.blocks).toHaveLength(1)
  expect(current().canvas.states[1].visibleBlockIds).toEqual(['a'])
  await apply('仅本步使用独立副本')
  const [original, copy] = current().canvas.blocks
  expect(copy).toMatchObject({ path: 'a-copy.html', shared: false, frame: original.frame })
  expect(current().canvas.states).toMatchObject([
    { initial: true, visibleBlockIds: ['a'] }, { visibleBlockIds: [copy.id] },
  ])
  expect(screen.getByText(/仅“原始 副本”使用此独立副本/)).toBeInTheDocument()
  click('打开原件')
  expect(open).toHaveBeenCalledWith(copy.path)
  enter('对象X', '207')
  await apply('应用位置和尺寸')
  expect(current().canvas.blocks.map(b => b.frame.x)).toEqual([40, 207])
  expect(edits).toHaveLength(3)
  expect(screen.getByText(/独立原件、位置/)).toBeInTheDocument()
  await apply('复制状态 原始 副本')
  const variant = current().canvas.blocks[2]
  expect(variant.path).not.toBe(copy.path)
  expect(variant.frame.x).toBe(207)
  expect(current().canvas.states[2].visibleBlockIds).toEqual([variant.id])
  await apply('恢复全部差异')
  expect(current().canvas.states.map(s => s.visibleBlockIds)).toEqual([['a'], [copy.id], ['a']])
  expect(screen.queryByText(/本步差异/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /原始.*初始/ }))
  expect(screen.getByRole('button', { name: /a-copy.html/ })).toBeDisabled()
  expect(screen.getByRole('button', { name: /a\.html/ })).toBeEnabled()
})

it('可从没有步骤的页面新建初始步骤，并按对象恢复显隐', async () => {
  const { apply, current } = fixture()
  await apply('删除状态 原始')
  click('新增状态')
  enter('状态名称', '活动开始')
  expect(screen.getByLabelText('设为初始状态')).toBeChecked()
  fireEvent.click(screen.getByRole('group', { name: '显示对象' }).querySelector('input')!)
  await apply('保存状态')
  expect(current().canvas.states[0]).toMatchObject({ name: '活动开始', initial: true, visibleBlockIds: [] })
  await apply(screen.getByRole('button', { name: /^恢复差异/ }).getAttribute('aria-label')!)
  expect(current().canvas.states[0].visibleBlockIds).toEqual(['a'])
})

it('删除最后一个步骤不让副本遮住原件，显示全部仍能取回副本', async () => {
  const { apply } = fixture()
  await apply('仅本步使用独立副本')
  await apply('删除状态 原始')
  const local = () => screen.getByRole('button', { name: /a-copy\.html/ })
  expect(local()).toBeDisabled()
  click('显示全部')
  expect(local()).toBeEnabled()
  click('返回当前场景')
  expect(local()).toBeDisabled()
})

it('switches, retargets, orders and removes cameras and changes the initial state atomically', async () => {
  const { apply, current, edits } = fixture()
  expect(screen.getByRole('button', { name: /原始.*初始/ })).toHaveAttribute('aria-pressed', 'true')
  click('新增镜头')
  enter('镜头名称', '细节')
  await apply('保存镜头')
  expect(current().canvas.cameras[1].blockId).toBe('a')
  await apply('上移细节')
  expect(current().canvas.cameras[0].name).toBe('细节')
  click('起始')
  expect(screen.getByRole('button', { name: '起始' })).toHaveAttribute('aria-pressed', 'true')
  click('编辑镜头 细节')
  enter('镜头目标', '')
  enter('镜头宽', '200')
  await apply('保存镜头')
  expect(current().canvas.cameras[0].viewport?.w).toBe(200)
  expect(current().canvas.cameras[0].blockId).toBeUndefined()
  await apply('删除镜头 细节')
  expect(screen.getByRole('button', { name: '全景' })).toHaveAttribute('aria-pressed', 'true')
  click('新增状态')
  enter('状态名称', '仅背景')
  fireEvent.click(screen.getByLabelText('设为初始状态'))
  fireEvent.click(screen.getByRole('checkbox', { name: /a.html/ }))
  await apply('保存状态')
  expect(edits.at(-1)?.map(op => op.op)).toEqual(['state.update', 'state.add'])
  expect(current().canvas.states[1]).toMatchObject({ name: '仅背景', initial: true, visibleBlockIds: [] })
  expect(screen.getByRole('button', { name: /^1 · a\.html$/ })).toBeDisabled()
  click('编辑状态 仅背景')
  enter('状态名称', '开场')
  await apply('保存状态')
  click('显示全部')
  expect(screen.getByRole('button', { name: /a.html/ })).toBeEnabled()
  const count = edits.length
  click('返回当前场景')
  expect(screen.getByRole('button', { name: /^1 · a\.html$/ })).toBeDisabled()
  expect(screen.getByRole('button', { name: /开场.*初始/ })).toHaveAttribute('aria-pressed', 'true')
  expect(edits).toHaveLength(count)
  await apply('删除状态 开场')
  expect(current().canvas.states).toMatchObject([{ id: 'before', initial: true }])
})
