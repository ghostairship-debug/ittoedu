// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { buildToc, type ProjectData } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { sharedPageImport } from '../../../src/core/v2/sharedPageImport'
import { GlxPageRail } from '../../../src/renderer/glx/GlxPageRail'
import { movePages, removalImpact, removePages } from '../../../src/renderer/glx/glxPageOperations'
import { inspectProgramRoutes } from '../../../src/shared/html/programRoutes'

afterEach(cleanup)

function setup(prepare?: (project: ProjectData) => void) {
  const pages = ['开场', '实验', '小结', '结语'].map((title, i) => ({
    id: String(i), title, path: 'pages/' + i + '.html', width: 800, height: 600,
    chapter: ['上篇', '上篇', '下篇', '上篇'][i],
  }))
  const source: ProjectData = {
    manifest: { schemaVersion: 2, projectId: 'lecture', title: '课堂', entry: pages[0].path, exportPolicy: 'safe' },
    deck: { pages, toc: buildToc(pages) },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { ...Object.fromEntries(pages.map(p => [p.path, '<p>' + p.title + '</p>'])),
      'pages/0-COPY.html': '保留', 'blank.html': '' },
  }
  prepare?.(source)
  const session = new ProjectEditSession(source)
  const onError = vi.fn()
  const edit = vi.fn(async (operations: ProjectEditInput['operations']) => {
    session.edit({ operationId: 'edit-' + session.revision, expectedRevision: session.revision, operations })
  })
  function App() {
    const [project, setProject] = useState(session.snapshot())
    const [pageId, onPage] = useState('0')
    async function onEdit(operations: ProjectEditInput['operations']) {
      await edit(operations)
      setProject(session.snapshot())
    }
    return <GlxPageRail {...{ project, pageId, onPage, onEdit, onError }} onAdd={async () => {
      await onEdit([{ op: 'page.add', page: { ...pages[0], id: 'blank', path: 'blank.html', title: '空白页' } }])
      onPage('blank')
    }} />
  }
  render(<App />)
  const user = userEvent.setup()
  const click = (name: string) => user.click(screen.getByRole('button', { name }))
  const select = (name: string, value: string) => user.selectOptions(screen.getByLabelText(name), value)
  const rename = async (name: string, value: string) => {
    const field = screen.getByRole('textbox', { name })
    await user.clear(field)
    await user.type(field, value + '{Enter}')
  }
  return { session, edit, onError, click, select, rename }
}

it('adds, renames, copies the original beside its source in one edit and only selects a new page on success', async () => {
  const { session, edit, onError, click, rename } = setup()
  await click('复制页面')
  const copy = session.snapshot().deck.pages[1]
  expect(copy.path).toBe('pages/0-copy2.html')
  expect(session.snapshot().files).toMatchObject({ 'pages/0-COPY.html': '保留', [copy.path]: '<p>开场</p>' })
  expect(session.undoDepth).toBe(1)
  expect(screen.getByTitle('开场 副本')).toHaveAttribute('aria-current', 'page')
  await click('重命名页面')
  await rename('页面名称', '串场')
  expect(session.snapshot().deck.pages[1].title).toBe('串场')
  edit.mockRejectedValueOnce(new Error('版本已变化'))
  await click('删除页面')
  expect(onError).toHaveBeenCalledWith('版本已变化')
  expect(screen.getByTitle('串场')).toHaveAttribute('aria-current', 'page')
  await click('删除页面')
  expect(screen.getByTitle('实验')).toHaveAttribute('aria-current', 'page')
  await click('添加空白页')
  expect(screen.getByTitle('空白页')).toHaveAttribute('aria-current', 'page')
})

it('uses current order for relative turns while keeping a fixed destination after drag and button moves', async () => {
  const { session, click, select } = setup()
  await click('章节与页序')
  await select('固定跳转', '2')
  const dataTransfer = { setData: vi.fn() }
  await act(async () => {
    fireEvent.dragStart(screen.getByTitle('结语'), { dataTransfer })
  })
  await act(async () => {
    fireEvent.dragOver(screen.getByTitle('实验'), { dataTransfer })
    fireEvent.drop(screen.getByTitle('实验'), { dataTransfer })
  })
  const order = () => session.snapshot().deck.pages.map(p => p.id).join('')
  expect(order()).toBe('0312')
  await click('下移页面')
  expect(order()).toBe('0132')
  await click('上移页面')
  await click('上一页')
  expect(screen.getByLabelText('固定跳转')).toHaveValue('2')
  await click('下一页')
  expect(screen.getByTitle('结语')).toHaveAttribute('aria-current', 'page')
  await click('上一页')
  await click('跳至固定页')
  expect(screen.getByTitle('小结')).toHaveAttribute('aria-current', 'page')
  await click('删除页面')
  expect(screen.getByLabelText('处理来链 1')).toHaveValue('')
  await click('确认删除')
  expect(session.snapshot().deck.pages[0].nextPageId).toBeUndefined()
})

it('shares selection between the horizontal strip, grid and chapter list and moves a batch once', async () => {
  const { session, click, select } = setup()
  const ids = () => session.snapshot().deck.pages.map(p => p.id)
  await userEvent.click(screen.getByTitle('实验'))
  fireEvent.click(screen.getByTitle('结语'), { ctrlKey: true })
  await click('页面总览')
  expect(screen.getByTitle('实验')).toHaveAttribute('aria-pressed', 'true')
  await userEvent.type(screen.getByLabelText('搜索页面和章节'), '结语')
  expect(screen.queryByTitle('实验')).toBeNull()
  await userEvent.clear(screen.getByLabelText('搜索页面和章节'))
  await select('所属章节', '下篇 · 3')
  expect(ids()).toEqual(['0', '2', '1', '3'])
  expect(session.snapshot().deck.toc[1].pageIds).toEqual(['2', '1', '3'])
  expect(session.undoDepth).toBe(1)
  await click('章节与页序')
  await click('收起章节 · 下篇')
  expect(screen.queryByTitle('结语')).toBeNull()
  await click('展开章节 · 下篇')
  await click('返回页带')
  await userEvent.click(screen.getByTitle('结语'))
  await click('页面选项 · 结语')
  await click('设为入口页')
  expect(session.snapshot().manifest.entry).toBe('pages/3.html')
  await click('收起页带')
  expect(screen.queryByTitle('开场')).toBeNull()
  await click('展开页带')
  expect(screen.getByTitle('结语')).toHaveAttribute('aria-current', 'page')
})

it('reveals the active chapter after moving out of a multi-selection with the rail collapsed', async () => {
  const { click } = setup()
  fireEvent.click(screen.getByTitle('实验'), { shiftKey: true })
  expect(screen.getByTitle('开场')).toHaveAttribute('aria-pressed', 'true')
  await click('收起章节 · 下篇')
  await click('收起页带')
  await click('下一页')
  expect(screen.queryByTitle('小结')).toBeNull()
  await click('展开页带')
  expect(screen.getByTitle('小结')).toHaveAttribute('aria-current', 'page')
  expect(screen.getByTitle('小结')).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByTitle('开场')).toHaveAttribute('aria-pressed', 'false')
})

it('finds the requested page number among same-named imports and identifies the page being renamed', async () => {
  const same = '湖岸观察'
  const { click, rename, session } = setup(project => {
    project.deck.pages[0].title = same
    project.deck.pages[1].title = same
  })
  await click('页面总览')
  const search = screen.getByLabelText('搜索页面和章节')
  await userEvent.type(search, '2')
  // The third page has "2" in its internal path, not its page number.
  expect(screen.queryByTitle('小结')).toBeNull()
  expect(screen.getByTitle(same)).not.toHaveAttribute('aria-current')
  expect(session.undoDepth).toBe(0)
  await click('页面选项 · 第 2 页 · ' + same)
  await click('改名')
  expect(screen.getByText('重命名第 2 页')).toBeVisible()
  await rename('页面名称', '黄昏观测')
  expect(screen.getByTitle('黄昏观测')).toHaveAttribute('aria-current', 'page')
  expect(session.snapshot().deck.pages.map(p => p.title)).toEqual([same, '黄昏观测', '小结', '结语'])
  expect(session.undoDepth).toBe(1)
})

it('reveals the actual selection after leaving search results or renaming a match', async () => {
  const { click, rename, session } = setup()
  await click('章节与页序')
  const search = screen.getByLabelText('搜索页面和章节')
  await userEvent.type(search, '开场')
  await click('下一页')
  expect(screen.getByTitle('实验')).toHaveAttribute('aria-current', 'page')
  expect(search).toHaveValue('')
  await userEvent.type(search, '实验')
  await click('重命名页面')
  await rename('页面名称', '原理')
  expect(screen.getByTitle('原理')).toHaveAttribute('aria-current', 'page')
  expect(search).toHaveValue('')
  await userEvent.type(search, '结语')
  expect(screen.queryByTitle('原理')).toBeNull()
  await click('定位当前页')
  expect(screen.getByTitle('原理')).toHaveAttribute('aria-current', 'page')
  expect(session.undoDepth).toBe(1)
})

it('uses a surviving gap anchor, including a selected page on either side of the gap', () => {
  const { session } = setup()
  const operations = movePages(session.snapshot().deck.pages, ['3', '0'], 2)
  session.edit({ operationId: 'move-group', expectedRevision: 0, operations })
  expect(session.snapshot().deck.pages.map(p => p.id)).toEqual(['1', '0', '3', '2'])
})

it('repoints a fixed link and an outlet separately and leaves dynamic handlers alone', () => {
  const { session } = setup()
  const project = session.snapshot()
  project.deck.pages[0].nextPageId = '2'
  project.deck.pages[1].outlets = [{ id: 'open', pageId: '2' }]
  const path = 'pages/0.html'
  const original = '<a data-jump="2">A</a><button onclick="window.reader.go(\'2\')">B</button><script>go(id)</script>'
  project.files[path] = original
  const impact = removalImpact(project, ['2'])
  expect(impact.incoming).toHaveLength(4)
  expect(impact.unchecked.has(path)).toBe(true)
  const { operations, changes } = removePages(project, impact, ['3', '0', '1', ''], undefined)
  expect(operations).toEqual([
    { op: 'page.update', pageId: '0', patch: { nextPageId: '3' } },
    { op: 'outlet.set', pageId: '1', id: 'open', target: { pageId: '0' } },
    { op: 'page.remove', pageId: '2' },
  ])
  expect(changes).toEqual([{ path, before: original, after: '<a data-jump="1">A</a><button>B</button><script>go(id)</script>' }])
})

it('repairs placement clicks independently, including a camera link, without losing emphasis', async () => {
  const { session, click, select } = setup(project => {
    project.files['mark.svg'] = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    const viewport = { x: 10, y: 10, w: 90, h: 90 }
    project.canvas.cameras = [{ pageId: '2', id: 'old', name: '旧镜头', viewport },
      { pageId: '3', id: 'new', name: '新镜头', viewport }]
    project.canvas.blocks = ['去另页', '改镜头', '保留强调', '仅跳转', '同时删除'].map((name, index) => ({
      name, id: name, path: 'mark.svg', pageId: index === 4 ? '2' : '0', shared: true,
      frame: { x: 100 * index, y: 10, w: 90, h: 90, z: index },
      onClick: { pageId: '2', cameraId: index === 1 ? 'old' : undefined,
        emphasis: index === 3 ? undefined : { seconds: 0.4 } },
    }))
  })
  await userEvent.click(screen.getByTitle('小结'))
  await click('删除页面')
  expect(screen.getAllByLabelText(/^处理来链/)).toHaveLength(4)
  expect(screen.getByText(/单击 改镜头 · 镜头 旧镜头/)).toBeInTheDocument()
  await select('处理来链 1', '1')
  await select('处理来链 2', 'camera:new')
  await click('确认删除')
  expect(session.undoDepth).toBe(1)
  const emphasis = { seconds: 0.4 }
  expect(session.snapshot().canvas.blocks.map(b => b.onClick)).toEqual([
    { pageId: '1', emphasis }, { pageId: '3', cameraId: 'new', emphasis }, { emphasis }, undefined,
  ])
  expect(session.undo()).toBe(true)
  expect(session.snapshot().canvas.blocks[1].onClick).toMatchObject({ pageId: '2', cameraId: 'old' })
})

it('deletes a native page and reconnects its two program actions independently in one undoable edit', async () => {
  const original = '<script>const pages=[{id:"a",title:"甲",jump:()=>go(1)},{id:"b",title:"乙"},{id:"c",title:"丙",jump:()=>go(1)}];' +
    'let at=0;function go(i){at=i}const next=()=>go(at+1),view=()=>pages[at]</script>'
  const { session, click, select, edit, onError } = setup(project => {
    const first = project.deck.pages[0]
    project.files[first.path] = original
    project.deck.pages.splice(0, 1, ...sharedPageImport(first, original)!)
    project.deck.toc = buildToc(project.deck.pages)
  })
  const [a, b, c] = session.snapshot().deck.pages
  await userEvent.click(screen.getByTitle('乙'))
  expect(screen.getByTitle('乙')).toHaveAttribute('aria-current', 'page')
  await click('删除页面')
  expect(screen.getAllByLabelText(/^处理来链/)).toHaveLength(2)
  const confirm = screen.getByRole('button', { name: '确认删除' })
  expect(confirm).toBeDisabled()
  const choices = screen.getByLabelText<HTMLSelectElement>('处理来链 1').options
  expect(Array.from(choices, o => o.value).filter(Boolean)).toEqual([a.id, c.id])
  await select('处理来链 1', a.id)
  expect(confirm).toBeDisabled()
  await select('处理来链 2', c.id)
  await click('确认删除')
  expect(onError).not.toHaveBeenCalled()
  const [first, second] = inspectProgramRoutes(original)!.fixed
  expect(edit).toHaveBeenCalledExactlyOnceWith([{ op: 'page.remove', pageId: b.id,
    redirect: { [first.key]: a.id, [second.key]: c.id } }])
  const result = session.snapshot()
  expect(result.deck.pages.filter(p => p.view).map(p => p.id)).toEqual([a.id, c.id])
  const next = inspectProgramRoutes(result.files[a.path] as string)
  expect(next?.pages.map(p => p.id)).toEqual(['a', 'c'])
  expect(next?.fixed.map(f => f.target)).toEqual(['a', 'c'])
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot().deck.pages[1]).toEqual(b)
  expect(session.snapshot().files[a.path]).toBe(original)
})

it('manages repeated chapter runs independently, moves pages into a run, creates a subchapter and toggles the reader TOC', async () => {
  const { session, click, select, rename } = setup()
  const deck = () => session.snapshot().deck
  await click('章节与页序')
  await select('所属章节', '上篇 · 4')
  expect(deck().toc.at(-1)).toEqual({ chapter: '上篇', pageIds: ['3', '0'] })
  await userEvent.click(screen.getAllByTitle('管理章节 · 上篇')[1])
  await rename('章节名称', '尾声')
  expect(deck().toc[0].chapter).toBe('上篇')
  await click('尾声')
  await click('上移章节')
  expect(deck().pages.map(p => p.id)).toEqual(['1', '3', '0', '2'])
  await select('所属章节', 'child')
  await rename('子章节名称', '彩蛋')
  expect(deck().pages[2].chapterPath).toEqual(['尾声', '彩蛋'])
  await click('彩蛋')
  await click('解散章节并保留页面')
  expect(deck().pages[2].chapterPath).toEqual(['尾声'])
  await click('新建章节')
  await rename('新章节名称', '思考')
  expect(deck().toc[2]).toEqual({ chapter: '思考', pageIds: ['0'] })
  await userEvent.click(screen.getByLabelText('读者目录'))
  expect(deck().showToc).toBe(false)
})
