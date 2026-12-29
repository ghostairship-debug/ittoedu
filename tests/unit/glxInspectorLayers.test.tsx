// @vitest-environment jsdom
import { Profiler, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { buildToc, parseProject, type BackgroundScope, type ProjectData } from '../../src/core/v2/guolingProject'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { GlxInspector } from '../../src/renderer/glx/GlxInspector'

afterEach(cleanup)

const button = (name: string) => screen.getByRole('button', { name })
const change = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } })

function mount(selected = ['a'], image = false, across = false, prerequisite = false, setup?: (project: ProjectData) => void) {
  const initial = parseProject({
    manifest: { schemaVersion: 2, projectId: 'work', title: '月报', entry: 'index.html' },
    deck: { pages: ['one', 'two', 'three'].map(id => ({ id, title: id, path: 'index.html', width: 960, height: 540 })),
      toc: [{ pageIds: ['one', 'two', 'three'] }], background: { image: 'logo.svg' } },
    files: { 'index.html': '首页', 'a.html': '标题', 'b.html': '正文', 'logo.svg': '<svg/>' },
    canvas: { blocks: ['a', 'b', 'c'].map((id, i) => ({ id, pageId: 'one', path: id === 'a' ? image ? 'logo.svg' : 'a.html' : 'b.html',
      ...(image && id === 'a' && { image: { fit: 'cover', focusX: .35 }, rotation: 15, outlets: [{ id: 'open', pageId: 'two' }],
        onClick: { pageId: 'one', cameraId: 'm', emphasis: { seconds: .2 } } }),
      locked: id === 'c', frame: { x: i * 250, y: 30, w: 200, h: 120, z: i }, opacity: id === 'b' ? 0.4 : 1 })),
      states: prerequisite ? [{ id:'seen', pageId:'two', name:'看过说明' }] : [],
      cameras: [{ id: 'm', pageId: 'one', name: '镜头一', viewport: { x: 0, y: 24, w: 600, h: 300 } },
        ...(across ? [{ id: 'n', pageId: 'two', name: '远景', viewport: { x: 0, y: 0, w: 960, h: 540 } }] : [])] },
    bindings: { links: [] },
  })
  setup?.(initial)
  const session = new ProjectEditSession(initial)
  const error = vi.fn(), demo = vi.fn()
  const frame = vi.fn(), background = vi.fn(async (_scope: BackgroundScope) => {})
  const present = vi.fn(), locate = vi.fn(), open = vi.fn()
  function Inspector() {
    const [ids, select] = useState(selected)
    const [camera, switchTo] = useState<string>()
    const [route, selectRoute] = useState<string>()
    const [stop, visit] = useState(0)
    const [revision, update] = useState(session.revision)
    return <GlxInspector pageId="one" selected={ids} project={session.snapshot()} onSelect={select}
      selectedPages={['one', 'three']} onOpen={open} onState={vi.fn()} onCamera={switchTo} cameraId={camera}
      routeId={route} onRoute={selectRoute} stopIndex={stop} onStop={visit} onPresentRoute={present} onLocateCamera={locate}
      onFrameCamera={frame} onImportBackground={background} onDemonstrate={demo}
      onError={error} onEdit={async operations => {
        update(session.edit({ operationId: 'change-' + revision, expectedRevision: revision, operations }).revision)
      }} />
  }
  const rendered = vi.fn()
  render(<Profiler id="inspector" onRender={rendered}><Inspector /></Profiler>)
  const act = async (fn: () => void) => {
    const before = session.revision
    fn()
    await waitFor(() => {
      expect(error).not.toHaveBeenCalled()
      expect(session.revision).toBe(before + 1)
      expect(screen.getByRole('group', { name: '画布检查器' })).toBeEnabled()
    })
  }
  return { project: () => session.snapshot(), demo, frame, background, present, locate, open, rendered,
    apply: (name: string) => act(() => fireEvent.click(button(name))), act }
}

it('distinguishes a live web selection from a placed object and keeps same-named originals separate', () => {
  const first = '初稿/index.html', second = '定稿/index.html', page = 'web/import/观察.html'
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'course', title: '观察', entry: page },
    deck: { pages: [{ id: 'one', title: '湖岸', path: page, width: 960, height: 540 }], toc: [{ pageIds: ['one'] }] },
    files: { [page]: '观察', [first]: '初稿', [second]: '定稿' },
    canvas: { blocks: [{ id: 'note', pageId: 'one', path: first, frame: { x: 0, y: 10, w: 80, h: 90, z: 1 } }],
      cameras: [], states: [] },
    bindings: { links: [] },
  })
  const onOpen = vi.fn()
  const panel = (inlineSelectionCount: number) => <GlxInspector pageId="one" project={project} selected={[]}
    inlineSelectionCount={inlineSelectionCount} onSelect={vi.fn()} onOpen={onOpen} onCamera={vi.fn()}
    onState={vi.fn()} onEdit={vi.fn()} onError={vi.fn()} />
  const { rerender } = render(panel(2))
  expect(screen.getByText('网页内容 · 已选 2 项')).toBeVisible()
  expect(screen.queryByLabelText('对象X')).not.toBeInTheDocument()
  expect(screen.getByLabelText('工程原件')).toHaveDisplayValue('观察.html')
  expect(screen.getByLabelText('工程原件')).toHaveValue(page)
  change('工程原件', second)
  expect(screen.getByLabelText('工程原件')).toHaveDisplayValue(second)
  fireEvent.click(button('打开原件'))
  expect(onOpen).toHaveBeenCalledWith(second)
  rerender(panel(0))
  expect(screen.queryByText('网页内容 · 已选 2 项')).not.toBeInTheDocument()
})

it('identifies same-named web imports and their styles by page while opening the exact original', () => {
  const roots = ['web/b9804957-d00d-4e94-8772-4b10fe5e4510/', 'web/a4a261aa-ebcc-4b51-8c0c-cb43e9185812/']
  const { open } = mount([], false, false, false, project => {
    roots.forEach((root, i) => {
      project.deck.pages[i].path = root + '观察.html'
      project.files[root + '观察.html'] = '<link rel="stylesheet" href="观测.css">'
      project.files[root + '观测.css'] = 'body{color:' + (i ? 'navy' : 'green') + '}'
    })
  })
  const source = screen.getByLabelText('工程原件')
  expect(source).toHaveDisplayValue('第 1 页 · 观察.html')
  expect(source).toHaveAttribute('title', roots[0] + '观察.html')
  const blue = roots[1] + '观测.css'
  change('工程原件', blue)
  expect(source).toHaveDisplayValue('第 2 页 · 观测.css')
  expect(source).toHaveAttribute('title', blue)
  fireEvent.click(button('打开原件'))
  expect(open).toHaveBeenCalledWith(blue)
})

it('keeps the exact dragged coordinate when editing a different axis', async () => {
  const x = 136.81632653061223
  const { project, apply } = mount(['a'], false, false, false, p => { p.canvas.blocks[0].frame.x = x })
  const field = screen.getByLabelText('对象X')
  expect(field).toHaveValue(String(x))
  expect(field).toHaveAttribute('title', String(x))
  change('对象Y', '15.25')
  await apply('应用位置和尺寸')
  expect(project().canvas.blocks[0].frame).toMatchObject({ x, y: 15.25 })
})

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

it('shows all four selection edges while typing and applies fractional dimensions in one edit', async () => {
  const { project, apply } = mount(['a', 'b'])
  const edges = () => screen.getByRole('group', { name: '选区边界' })
  expect(edges()).toHaveTextContent(/左 0.*上 30.*右 450.*下 150/)
  change('选区X', '-')
  expect(edges()).toHaveTextContent('右 —')
  change('选区X', '-2.25')
  change('选区Y', '12')
  change('选区宽', '225')
  change('选区高', '60.5')
  expect(edges()).toHaveTextContent(/左 -2.25.*上 12.*右 222.75.*下 72.5/)
  await apply('应用选区位置与尺寸')
  expect(project().canvas.blocks[1].frame).toMatchObject({ x: 122.75, y: 12, w: 100, h: 60.5 })
  expect(edges()).toHaveTextContent(/右 222.75.*下 72.5/)
})

it('keeps page numbering, scene visibility and selection when dragging inside filtered layers', () => {
  const { rendered } = mount(['a', 'b', 'c'], false, false, false, project => {
    project.canvas.states.push({ id: 'only-b', pageId: 'one', name: '显示正文', initial: true, visibleBlockIds: ['b'] })
  })
  change('搜索图层', 'b.html')
  const visible = button('2 · b.html'), excluded = button('1 · b.html')
  expect(visible).toHaveAttribute('aria-pressed', 'true')
  expect(excluded).toHaveAttribute('aria-pressed', 'false')
  expect(excluded).toBeDisabled()
  const row = visible.closest('[data-layer-id]')!
  const dataTransfer = { types: ['application/x-glx-layer'] }
  fireEvent.dragOver(row, { dataTransfer })
  expect(row).toHaveAttribute('data-drop', 'above')
  rendered.mockClear()
  fireEvent.dragOver(row, { dataTransfer })
  expect(rendered).not.toHaveBeenCalled()
  expect(row).toHaveAttribute('data-drop', 'above')
  fireEvent.dragEnd(row)
  expect(row).not.toHaveAttribute('data-drop')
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

it('在页面面板选章节和当前步骤，按字段显示来源并单独恢复', async () => {
  const { project, apply, background } = mount(['a'], false, false, false, p => {
    p.canvas.states.push({ pageId: 'one', id: 'opening', name: '开场', initial: true })
    p.deck.pages[0].chapter = p.deck.pages[1].chapter = '总览'
    p.deck.toc = buildToc(p.deck.pages)
  })
  fireEvent.click(button('页面'))
  change('背景范围', 'chapter-1')
  change('背景颜色', '#cc2288')
  await apply('应用底色')
  expect(project().deck.sections).toEqual([{ depth: 1, pageIds: ['one', 'two'], background: { color: '#cc2288' } }])
  change('背景范围', 'state-opening')
  expect(screen.getByLabelText('背景颜色')).toHaveValue('#cc2288')
  expect(screen.getByText(/底色 · 继承 · 章节 · 总览/)).toBeInTheDocument()
  expect(screen.getByText(/背景图 · 继承 · 全作/)).toBeInTheDocument()
  change('背景颜色', '#002244')
  await apply('应用底色')
  expect(project().canvas.states[0].background).toEqual({ color: '#002244' })
  expect(project().deck.pages[0].background).toBeUndefined()
  await apply('继承底色')
  expect(project().canvas.states[0].background).toBeUndefined()
  expect(screen.getByLabelText('背景颜色')).toHaveValue('#cc2288')
  fireEvent.click(button('导入背景图'))
  await waitFor(() => expect(background).toHaveBeenCalledWith({ stateId: 'opening' }))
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

it('fits global placements once with the whole deck unless explicitly excluded', async () => {
  const { project, act, apply } = mount()
  await act(() => change('所在层', 'front'))
  fireEvent.click(button('页面'))
  change('画幅范围', 'all')
  change('画幅变更方式', 'scale')
  expect(screen.getByLabelText('同时适配全局层')).toBeChecked()
  change('画幅宽', '480')
  change('画幅高', '270')
  await apply('应用画幅')
  expect(project().canvas.blocks[0].frame).toMatchObject({ y: 15, w: 100, h: 60 })
  expect(project().deck.pages.map(p => p.width)).toEqual([480, 480, 480])
  fireEvent.click(screen.getByLabelText('同时适配全局层'))
  await apply('恢复默认')
  expect(project().canvas.blocks[0].frame).toMatchObject({ y: 15, w: 100, h: 60 })
  expect(project().deck.pages.map(p => p.width)).toEqual([1280, 1280, 1280])
})

it('retains image presentation and outlet targets on a new reference without surfacing named states for a new page', async () => {
  const { project, apply, open } = mount(['a'], true)
  fireEvent.click(button('编辑图形'))
  expect(open).toHaveBeenCalledWith('logo.svg', undefined, 'a')
  expect(screen.queryByRole('button', { name: '新增状态' })).toBeNull()
  await apply('共享引用')
  const { blocks } = project().canvas
  expect(blocks[3]).toMatchObject({ path: 'logo.svg', rotation: 15, shared: true,
    image: { fit: 'cover', focusX: .35 }, outlets: [{ id: 'open', pageId: 'two' }] })
  expect(blocks[3].id).not.toBe(blocks[0].id)
  expect(blocks[3].onClick).toEqual({ pageId: 'one', cameraId: 'm', emphasis: { seconds: .2 } })
  expect(screen.getByText('共享内容 · 修改原件影响 2 处')).toBeInTheDocument()
})

it('uses the canvas framing request, moves the first camera and redirects a click on deletion', async () => {
  const { project, apply, frame } = mount(['a'], true)
  fireEvent.click(button('画布取景'))
  expect(frame).toHaveBeenLastCalledWith(undefined)
  fireEvent.click(button('镜头一'))
  fireEvent.click(button('调整取景'))
  expect(frame).toHaveBeenLastCalledWith('m')
  fireEvent.click(button('编辑镜头 镜头一'))
  fireEvent.click(screen.getByLabelText('进入本页时使用此镜头'))
  change('镜头过渡时长', '0.6')
  change('镜头缓动', 'ease-out')
  change('镜头旋转角度', '-22')
  await apply('保存镜头')
  expect(project().canvas.cameras[0]).toMatchObject({ initial: true, seconds: .6, easing: 'ease-out', rotation: -22 })
  fireEvent.click(button('新增镜头'))
  change('镜头名称', '放大图标')
  fireEvent.click(screen.getByLabelText('进入本页时使用此镜头'))
  await apply('保存镜头')
  const [first, second] = project().canvas.cameras
  expect(first.initial).toBeFalsy()
  expect(second).toMatchObject({ blockId: 'a', initial: true })
  fireEvent.click(button('删除镜头 镜头一'))
  expect(screen.getByRole('alert')).toHaveTextContent('解除 1 处跳转')
  expect(project().canvas.cameras).toHaveLength(2)
  fireEvent.change(screen.getByLabelText(/logo.svg · 单击/), { target: { value: 'camera:' + second.id } })
  await apply('确认删除镜头')
  expect(project().canvas.blocks[0].onClick).toEqual({ pageId: 'one', cameraId: second.id, emphasis: { seconds: .2 } })
  expect(project().canvas.cameras).toHaveLength(1)
})

it('anchors only to eligible frames and detaches without changing the current placement', async () => {
  const { act, project } = mount()
  const before = project().canvas.blocks[0].frame
  await act(() => change('跟随框', 'id:b'))
  expect(project().canvas.blocks[0].anchorId).toBe('b')
  fireEvent.click(button('2 · b.html'))
  const choices = Array.from((screen.getByLabelText('跟随框') as HTMLSelectElement).options, option => option.value)
  expect(choices).not.toContain('id:a')
  fireEvent.click(button('3 · a.html'))
  await act(() => change('跟随框', 'id:'))
  expect(project().canvas.blocks[0].anchorId).toBeUndefined()
  expect(project().canvas.blocks[0].frame).toEqual(before)
})

it('keeps route copies independent, reveals per visit and drops invalid reveals when redirecting across pages', async () => {
  const { act, apply, project, present, locate } = mount(['a'], false, true)
  fireEvent.click(button('新建路线'))
  change('路线名称', '短讲')
  fireEvent.click(screen.getByLabelText('按页序加入全部镜头'))
  fireEvent.click(screen.getByLabelText('设为默认路线'))
  await apply('保存路线')
  const initial = project().canvas.routes![0]
  expect(initial).toMatchObject({ name: '短讲', initial: true, stops: [{ cameraId: 'm' }, { cameraId: 'n' }] })
  await apply('加入')
  fireEvent.click(button('编辑停靠 3'))
  change('停靠标注', '回访')
  change('加入逐个展开', 'a')
  change('加入逐个展开', 'b')
  fireEvent.click(button('提前展开 2'))
  await apply('保存停靠')
  await apply('上移停靠 3')
  const master = project().canvas.routes![0]
  expect(master.stops).toEqual([{ cameraId: 'm' }, { cameraId: 'm', label: '回访', revealBlockIds: ['b', 'a'] }, { cameraId: 'n' }])
  fireEvent.click(button('定位'))
  expect(locate).toHaveBeenCalledWith('m')
  fireEvent.click(button('从此讲解'))
  expect(present).toHaveBeenCalledWith(initial.id, 1)
  fireEvent.click(button('复制路线'))
  change('路线名称', '本场')
  await apply('保存路线')
  fireEvent.click(button('编辑停靠 2'))
  change('停靠镜头', 'n')
  await apply('保存停靠')
  const other = project().canvas.routes![1]
  expect(other.stops[1]).toEqual({ cameraId: 'n', label: '回访' })
  expect(project().canvas.routes![0]).toEqual(master)
  fireEvent.click(button('一键讲解'))
  expect(present).toHaveBeenLastCalledWith(other.id, 0)
  change('本次路线', 'default')
  fireEvent.click(button('一键讲解'))
  expect(present).toHaveBeenLastCalledWith(initial.id, 0)
  expect(project().deck.pages.every(p => !p.nextPageId)).toBe(true)
  fireEvent.click(button('删除镜头 镜头一'))
  expect(screen.getByRole('alert')).toHaveTextContent('影响 2 条讲解路线')
  fireEvent.change(screen.getByLabelText(/短讲 · 第 2 站/), { target: { value: 'n' } })
  await act(() => fireEvent.click(button('确认删除镜头')))
  expect(project().canvas.routes![0].stops).toEqual([{ cameraId: 'n', label: '回访' }, { cameraId: 'n' }])
  expect(project().canvas.routes![1].stops.map(s => s.cameraId)).toEqual(['n', 'n'])
})

it('无状态页面能设置跨页共享变量和进入条件，移除最后一项即可解除限制', async () => {
  const { project,apply } = mount([])
  fireEvent.click(button('页面'))
  fireEvent.click(screen.getByText('共享变量 · 0 个初值'))
  fireEvent.click(button('添加共享变量'))
  change('共享变量名','总数')
  change('变量值','3')
  await apply('应用共享变量')
  expect(project().deck.variables).toEqual([{name:'总数',value:3}])
  fireEvent.click(screen.getByText('共享变量 · 1 个初值'))
  fireEvent.click(screen.getByText('进入条件 · 不限'))
  fireEvent.click(button('添加变量条件'))
  const form = button('应用进入条件').closest('form')!
  const set = (label:string,value:string) => fireEvent.change(form.querySelector('[aria-label="'+label+'"]')!,{target:{value}})
  set('共享变量名','总数')
  set('变量比较方式','>=')
  set('变量值','5')
  fireEvent.click(screen.getByText('从任意页进入时检查'))
  fireEvent.click(form.querySelector('[name="from"][value="two"]')!)
  fireEvent.click(screen.getByLabelText('满足条件时阻止进入'))
  change('阻止进入时提示','已用完次数')
  await apply('应用进入条件')
  expect(project().deck.pages[0].requires).toEqual({states:[],match:'all',message:'已用完次数',from:['two'],deny:true,
    variables:[{name:'总数',op:'>=',value:5}]})
  fireEvent.click(screen.getByText('进入条件 · 1 项'))
  fireEvent.click(button('添加条件组'))
  fireEvent.click(button('添加变量条件'))
  const second = button('应用进入条件').closest('form')!
  fireEvent.change(second.querySelector('[aria-label="共享变量名"]')!,{target:{value:'授权'}})
  change('未达到时提示','请先完成授权')
  fireEvent.click(button('上移条件组'))
  await apply('应用进入条件')
  expect(project().deck.pages[0].requires).toMatchObject({message:'请先完成授权',additional:[{message:'已用完次数'}]})
  fireEvent.click(screen.getByText('进入条件 · 2 项'))
  fireEvent.click(button('移除条件组'))
  fireEvent.click(button('移除条件 总数'))
  await apply('应用进入条件')
  expect(project().deck.pages[0].requires).toBeUndefined()
})

it('在目标页一次设置所有入口的前提状态及提示，转场独立设置方向和缓动', async () => {
  const { project, apply } = mount([],false,false,true)
  fireEvent.click(button('页面'))
  fireEvent.click(screen.getByText('进入条件 · 不限'))
  fireEvent.click(screen.getByLabelText('two · 看过说明'))
  change('未达到时提示','请先阅读说明')
  await apply('应用进入条件')
  expect(project().deck.pages[0].requires).toEqual({states:['seen'],match:'all',message:'请先阅读说明'})
  change('页面转场','slide')
  change('滑入方向','left')
  change('转场缓动','ease-in')
  await apply('应用转场')
  expect(project().deck.pages[0].transition).toEqual({seconds:.4,effect:'slide',from:'left',easing:'ease-in'})
})

it('sets the entry transition independently of navigation and retries an interrupted deck background import', async () => {
  const { project, apply, background } = mount()
  fireEvent.click(button('页面'))
  change('页面转场', 'slide')
  change('转场时长', '0.7')
  await apply('应用转场')
  expect(project().deck.pages[0].transition).toEqual({ seconds: .7, effect: 'slide' })
  expect(project().deck.pages[0].nextPageId).toBeUndefined()
  change('页面转场', '')
  await apply('应用转场')
  expect(project().deck.pages[0].transition).toBeUndefined()
  change('背景范围', 'all')
  background.mockRejectedValueOnce(new Error('图片读取失败'))
  fireEvent.click(button('导入背景图'))
  expect(await screen.findByRole('alert')).toHaveTextContent('图片读取失败')
  fireEvent.click(button('重新导入背景图'))
  await waitFor(() => expect(button('导入背景图')).toBeEnabled())
  expect(background.mock.calls).toEqual([['deck'], ['deck']])
})
