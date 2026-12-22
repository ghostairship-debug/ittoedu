// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { buildToc, type ProjectData } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { GlxFlowMap } from '../../../src/renderer/glx/GlxFlowMap'
import { flowEdges } from '../../../src/renderer/glx/glxFlowSource'
import { removalImpact, removePages, type RailEdit } from '../../../src/renderer/glx/glxPageOperations'
import { readGlxGestures, writeGlxGesture } from '../../../src/shared/html/v2/glxGesture'

afterEach(cleanup)

function setup(prepare?: (project: ProjectData) => void) {
  const pages = ['开场', '实验', '小结'].map((title, i) => ({
    id: 'p' + i, title, path: i + '.html', width: 960, height: 540, chapter: i === 2 ? '结尾' : '开篇',
  }))
  let value: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'demo', title: '演示', entry: pages[0].path, exportPolicy: 'safe' },
    deck: { pages, toc: buildToc(pages), navigation: 'authored' },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: {
      '0.html': '<button id="demo">试一试</button><img alt="星空" id="sky">',
      '1.html': '<p>实验</p>', '2.html': '<p>小结</p>',
    },
  }
  prepare?.(value)
  const onError = vi.fn(), onPlay = vi.fn(), onOpenPage = vi.fn(), onClose = vi.fn()
  const trail = [{ from: 'p0', to: 'p2', label: '程序按钮' }]
  function App() {
    const [project, update] = useState(value)
    const [pageId, onPage] = useState('p0')
    const [edgeId, onEdge] = useState<string>()
    const [selectedPages, onSelectPages] = useState<string[]>([])
    const onEdit: RailEdit = async (operations, changes) => {
      const files = { ...project.files }
      for (const c of changes ?? []) {
        expect(files[c.path]).toBe(c.before)
        files[c.path] = c.after
      }
      const session = new ProjectEditSession({ ...project, files })
      if (operations.length) session.edit({ operationId: 'edit', expectedRevision: session.revision, operations })
      value = session.snapshot()
      update(value)
    }
    return <GlxFlowMap {...{ project, pageId, selectedPages, onSelectPages, edgeId, onEdge, onPage, onEdit, onError,
      onOpenPage, onClose, onPlay, trail }} />
  }
  const { container } = render(<App />)
  const user = userEvent.setup()
  const click = (name: string) => user.click(screen.getByRole('button', { name }))
  const select = (name: string, text: string) => {
    const combo = screen.getByLabelText(name)
    return user.selectOptions(combo, within(combo).getByRole('option', { name: text }))
  }
  return { click, select, user, container, onError, onPlay, onOpenPage, edges: () => flowEdges(value), data: () => value }
}

it('点两端建线，显式选择实际对象和手势，复制、停用、删线均回到同一原件', async () => {
  const { click, select, container, edges, onError, onPlay } = setup()
  expect(container.querySelector('.glx-flow-route')).toBeNull()
  await click('从开场连线')
  await click('查看页面 · 小结')
  const add = screen.getByRole('button', { name: '添加连接' })
  expect(add).toBeDisabled()
  await select('触发对象', '星空')
  await select('触发方式', '向左滑动')
  await click('添加连接')
  expect(edges()).toMatchObject([{ from: 'p0', to: 'p2', trigger: 'swipe-left', source: '星空' }])
  await click('复制连接')
  await select('触发对象', '试一试')
  await select('触发方式', '单击')
  await select('目标页', '2 · 实验')
  await click('创建副本')
  expect(edges()).toHaveLength(2)
  await click('停用连接')
  expect(edges().find(e => e.source === '试一试')).toMatchObject({ disabled: true, to: 'p1' })
  await click('从此处试走')
  expect(onPlay).toHaveBeenCalledWith('p0')
  await click('删除连接')
  expect(edges()).toMatchObject([{ trigger: 'swipe-left', to: 'p2' }])
  expect(onError).not.toHaveBeenCalled()
})

it('按章节定位，筛选实际断线，选新去向修复原件', async () => {
  const { click, select, edges, onError } = setup(p => { p.files['0.html'] = '<button data-jump="missing">重试</button>' })
  await click('页序与章节')
  await click('开篇')
  expect(screen.getByRole('button', { name: '开篇' })).toHaveAttribute('aria-expanded', 'false')
  await click('聚焦整章 · 开篇')
  await click('断线')
  await userEvent.click(within(screen.getByLabelText('编排详情')).getByRole('button', { name: /单击 · 重试/ }))
  await select('目标页', '2 · 实验')
  await click('应用修改')
  expect(edges()).toMatchObject([{ to: 'p1', broken: false }])
  expect(onError).not.toHaveBeenCalled()
})

it('删页同时改指并解除同一原件手势内两次跳转，保留其他动作与时序', () => {
  const { data } = setup()
  const project = data()
  project.files['0.html'] = writeGlxGesture(project.files['0.html'] as string, {
    selector: '#sky', trigger: { kind: 'swipe', direction: 'left' }, branches: [{ actions: [
      { kind: 'page', target: 'p2', delay: 1.2, disabled: true }, { kind: 'show', target: '#demo' }, { kind: 'page', target: 'p2' },
    ] }],
  })
  const impact = removalImpact(project, ['p2'])
  expect(impact.incoming).toHaveLength(2)
  const { changes } = removePages(project, impact, ['p1', ''], undefined)
  expect(changes).toHaveLength(1)
  expect(readGlxGestures(changes[0].after)[0].branches[0].actions).toEqual([
    { kind: 'page', target: 'p1', delay: 1.2, disabled: true }, { kind: 'show', target: '#demo' },
  ])
})

it('拖卡只保存编排位置，观察轨迹只显示实际到达，均不产生作者未指定的导航', async () => {
  const { container, click, user, edges, data, onOpenPage, onError } = setup()
  const card = screen.getByRole('button', { name: '查看页面 · 开场' })
  const zoom = Number(container.querySelector('.glx-flow-world')!.getAttribute('data-zoom'))
  expect(zoom).not.toBe(1)
  await user.pointer([
    { keys: '[MouseLeft>]', target: card, coords: { clientX: 110, clientY: 98 } },
    { target: card, coords: { clientX: 111, clientY: 98 } },
    { keys: '[/MouseLeft]' },
  ])
  expect(data().deck.pages[0].flowPosition).toBeUndefined()
  await user.pointer([
    { keys: '[MouseLeft>]', target: card, coords: { clientX: 110, clientY: 98 } },
    { target: card, coords: { clientX: 130, clientY: 90 } },
    { keys: '[/MouseLeft]' },
  ])
  expect(data().deck.pages.map(p => p.id)).toEqual(['p0', 'p1', 'p2'])
  expect(data().deck.pages[0].flowPosition).toEqual({ x: Math.round(20 / zoom), y: Math.round(-8 / zoom) })
  await click('本次经过')
  expect(container.querySelector('.glx-flow-route[data-from="p0"][data-to="p2"]')).toBeTruthy()
  expect(container.querySelector('[data-handle=true]')).toBeNull()
  await click('定位经过的来源页')
  expect(onOpenPage).toHaveBeenCalledWith('p0')
  await click('全部')
  expect(container.querySelector('.glx-flow-route')).toBeNull()
  expect(edges()).toEqual([])
  expect(onError).not.toHaveBeenCalled()
})
