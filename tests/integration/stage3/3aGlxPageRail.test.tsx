// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { buildToc } from '../../../src/core/v2/guolingProject'
import { ProjectEditSession, type ProjectEditInput } from '../../../src/core/v2/projectEdit'
import { GlxPageRail } from '../../../src/renderer/glx/GlxPageRail'

afterEach(cleanup)

function setup() {
  const pages = ['开场', '实验', '小结', '结语'].map((title, i) => ({
    id: String(i), title, path: 'pages/' + i + '.html', width: 800, height: 600,
    chapter: ['上篇', '上篇', '下篇', '上篇'][i],
  }))
  const session = new ProjectEditSession({
    manifest: { schemaVersion: 2, projectId: 'lecture', title: '课堂', entry: pages[0].path },
    deck: { pages, toc: buildToc(pages) },
    canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
    files: { ...Object.fromEntries(pages.map(p => [p.path, '<p>' + p.title + '</p>'])),
      'pages/0-COPY.html': '保留', 'blank.html': '' },
  })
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
  expect(session.snapshot().deck.pages[0].nextPageId).toBeUndefined()
})

it('manages repeated chapter runs independently, moves pages into a run, creates a subchapter and toggles the reader TOC', async () => {
  const { session, click, select, rename } = setup()
  const deck = () => session.snapshot().deck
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
