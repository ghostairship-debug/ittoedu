// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { prepareProjectEdit, ProjectEditSession } from '../../../src/core/v2/projectEdit'
import { GlxSearch } from '../../../src/renderer/glx/GlxSearch'
import { writeHtmlTextOverrides, writeLiveStyle } from '../../../src/shared/html/liveEdit'
import { notePreviewIssue } from '../../../src/renderer/glx/glxPreviewIssues'
import { searchChanges, searchIndex, searchMatches, type GlxSearchChange } from '../../../src/renderer/glx/glxSearchIndex'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('keeps IME confirmation inside search and returns keyboard users to the invoking control', () => {
  const close = vi.fn(), locate = vi.fn()
  const origin = render(<button>发起查找</button>).getByRole('button')
  origin.focus()
  render(<GlxSearch open project={fixture()} revision={1} pageId="A" onClose={close} onEdit={vi.fn()} onLocate={locate} />)
  const input = screen.getByLabelText('查找工程内容')
  fireEvent.click(screen.getByRole('button', { name: '正文' }))
  fireEvent.change(input, { target: { value: '标题' } })
  for (const options of [{ isComposing: true }, { keyCode: 229 }]) fireEvent.keyDown(input, { key: 'Enter', ...options })
  expect(locate).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'ArrowDown' })
  const first = document.activeElement!
  expect(first).toHaveTextContent('标题')
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  const second = document.activeElement!
  expect(second).not.toBe(first)
  expect(second).toHaveTextContent('标题')
  fireEvent.keyDown(second, { key: 'ArrowUp' })
  expect(first).toHaveFocus()
  fireEvent.keyDown(first, { key: 'ArrowUp' })
  expect(input).toHaveFocus()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(close).toHaveBeenCalledTimes(1)
  expect(origin).toHaveFocus()
})

it('names the active project and routes Enter to a matched tab or a workspace search when no project content matches', () => {
  const open = vi.fn(), files = vi.fn(), locate = vi.fn()
  const commands = [
    { label: '打开 甲班 / 观察.glx', file: { name: '甲班 / 观察.glx', path: '/甲班/观察.glx', current: false }, run: open },
    { label: '打开 乙班 / 观察.glx', file: { name: '乙班 / 观察.glx', path: '/乙班/观察.glx', current: true }, run: vi.fn() },
    { label: '搜索工作空间文件', run: files },
  ]
  render(<GlxSearch open project={fixture()} revision={1} pageId="A" commands={commands} onClose={vi.fn()} onEdit={vi.fn()} onLocate={locate} />)
  expect(screen.getByLabelText('当前工程')).toHaveTextContent('乙班 / 观察.glx')
  const input = screen.getByLabelText('查找工程内容')
  fireEvent.change(input, { target: { value: '甲班' } })
  expect(screen.queryByText('0 条结果')).not.toBeInTheDocument()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(open).toHaveBeenCalledTimes(1)
  expect(files).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '气温记录' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(files).toHaveBeenCalledWith('气温记录')
  expect(locate).not.toHaveBeenCalled()
})

const page = (id: string) => ({ id, title: '页面' + id, path: id + '.html', width: 600, height: 400 })
const frame = { x: 0, y: 0, w: 70, h: 40, z: 1 }
function fixture() {
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '示例', entry: 'A.html' },
    deck: { pages: ['A', 'B'].map(page), toc: [{ pageIds: ['A', 'B'] }] },
    canvas: { blocks: [
      { id: 'shared', pageId: 'A', frame, path: 'shared.html', global: { mode: 'all', layer: 'front' } },
      { id: 'locked', pageId: 'B', frame, path: 'locked.html', locked: true },
    ], cameras: [], states: [] },
    files: {
      'A.html': '<link rel="stylesheet" href="theme.css"><p>标题标题 <em>富文本</em></p><dialog>标题</dialog>',
      'B.html': '<link rel="stylesheet" href="./theme.css"><h1 style="font-size:18px;color:#aaa">标题 &amp; 读数</h1>',
      'shared.html': '<button onclick="window.reader.outlet(\'detail\')">标题</button>',
      'locked.html': '<b>标题</b>',
      'theme.css': '/*#aaa*/:root{--brand:#aaa} h1 { color:var(--brand); font-family: sans-serif !important }',
      'C.html': '<script>const labels = [{id:"k", title:"当前分支"}]</script><p>标题</p>',
    }, bindings: { links: [] },
  })
}

it('scopes 本页 to the active source tab and retains the opening page for shared sources', async () => {
  const project = fixture(), edit = vi.fn()
  for (const p of project.deck.pages) {
    p.title = '观察'
    project.files[p.path] = '<p>东岸 <span>已记录</span></p><p>北岸 <span>已记录</span></p>'
  }
  project.files['shared.html'] = '<p>共用状态 <span>已记录</span></p>'
  const search = (path: string, owner = 'A') => <GlxSearch open project={project} revision={1} pageId={owner} activeSource={path}
    onClose={() => {}} onEdit={edit} onLocate={() => {}} />
  const { rerender } = render(search('B.html'))
  fireEvent.click(screen.getByRole('button', { name: '正文' }))
  fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: '已记录' } })
  fireEvent.change(screen.getByLabelText('查找范围'), { target: { value: 'page' } })
  expect(screen.getByText('第 2 页 · 观察')).toBeVisible()
  expect(screen.queryByLabelText(/选择 A.html/)).toBeNull()
  const north = screen.getAllByLabelText(/选择 B.html/)[1]
  expect(north).toHaveAttribute('aria-description', '2 · 观察 · 北岸')
  expect(north.closest('article')).toHaveTextContent('北岸 已记录')
  fireEvent.click(north)
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '复核' } })
  fireEvent.click(screen.getByRole('button', { name: '替换所选' }))
  expect(edit.mock.calls[0][0]).toMatchObject([{ path: 'B.html',
    after: '<p>东岸 <span>已记录</span></p><p>北岸 <span>复核</span></p>' }])
  await screen.findByText(/已修改 1 份原件/)
  fireEvent.click(north)
  rerender(search('shared.html'))
  expect(screen.getByText('第 1 页 · 观察')).toBeVisible()
  expect(screen.getAllByLabelText(/选择 A.html/)).toHaveLength(2)
  expect(screen.queryByLabelText(/选择 B.html/)).toBeNull()
  rerender(search('shared.html', 'B'))
  expect(screen.getByText('第 2 页 · 观察')).toBeVisible()
  expect(screen.queryByLabelText(/选择 A.html/)).toBeNull()
  const shared = screen.getByLabelText(/选择 shared.html/)
  expect(shared).toBeDisabled()
  expect(shared.closest('article')).toHaveTextContent('共用 2 处 · 另影响范围外 1 处')
  rerender(search('B.html'))
  expect(screen.getAllByLabelText(/选择 B.html/)[1]).not.toBeChecked()
})

it('keeps a checked occurrence on the same source range when a draft adds preceding fields', async () => {
  const project = fixture(), edit = vi.fn()
  project.files['A.html'] = '<p>原稿</p>'
  project.files['B.html'] = '<p>东岸 <span>已记录</span></p><p>北岸 <span>已记录</span></p>'
  const search = (open: boolean, drafts?: Record<string, string>) => <GlxSearch open={open} project={project}
    revision={1} pageId="A" drafts={drafts} onClose={() => {}} onLocate={() => {}} onEdit={edit} />
  const { rerender } = render(search(true))
  fireEvent.click(screen.getByRole('button', { name: '正文' }))
  fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: '已记录' } })
  fireEvent.click(screen.getAllByLabelText(/选择 B.html/)[1])
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '傍晚复核' } })
  rerender(search(false))
  rerender(search(true, { 'A.html': '<p>课堂</p><p>上午</p><p>原稿</p>' }))
  const [east, north] = screen.getAllByLabelText(/选择 B.html/)
  expect(east).not.toBeChecked()
  expect(north).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '替换所选' }))
  expect(edit.mock.calls[0][0]).toMatchObject([{ path: 'B.html',
    after: '<p>东岸 <span>已记录</span></p><p>北岸 <span>傍晚复核</span></p>' }])
  await screen.findByText(/已修改 1 份原件/)
})

it('lists page text without a query and distinguishes a single repeated label from a same-text batch', async () => {
  const project = fixture(), edit = vi.fn()
  project.files['A.html'] = '<div><p> 春天 </p><p>春天</p><strong>春天</strong><p>夏天</p></div>'
  project.files['B.html'] = '<p>春天</p>'
  render(<GlxSearch open project={project} revision={1} pageId="A" onClose={() => {}} onEdit={edit} onLocate={() => {}} />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  click('正文')
  fireEvent.change(screen.getByLabelText('查找范围'), { target: { value: 'page' } })
  expect(screen.getByText(/同文 2\/3/)).toBeVisible()
  fireEvent.click(screen.getAllByLabelText(/选择 A.html/)[1])
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '秋天' } })
  click('替换所选')
  expect(edit.mock.calls[0][0]).toMatchObject([{ path: 'A.html',
    after: '<div><p> 春天 </p><p>秋天</p><strong>春天</strong><p>夏天</p></div>' }])
  await screen.findByText(/已修改 1 份原件/)
  fireEvent.click(screen.getAllByLabelText(/选择 A.html/)[0])
  click('全选同文 3')
  click('替换所选')
  expect(edit.mock.calls[1][0]).toMatchObject([{ path: 'A.html',
    after: '<div><p> 秋天 </p><p>秋天</p><strong>秋天</strong><p>夏天</p></div>' }])
})

it('selects an individual occurrence and another page in one batch and finds the previous text without writing the script', async () => {
  const edit = vi.fn(), locate = vi.fn()
  function Harness() {
    const [project, update] = useState(fixture)
    const [revision, next] = useState(1)
    const save = async (changes: GlxSearchChange[], version: number) => {
      edit(changes, version)
      const files = { ...project.files }
      for (const change of changes) files[change.path] = change.after
      next(version + 1)
      update({ ...project, files })
    }
    return <GlxSearch open project={project} revision={revision} pageId="A" onClose={() => {}} onEdit={save} onLocate={locate} />
  }
  render(<Harness />)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  enter('查找工程内容', '标题')
  click('正文')
  expect(screen.getByLabelText(/选择 locked.html/)).toBeDisabled()
  expect(screen.getByLabelText(/选择 shared.html/)).toBeDisabled()
  fireEvent.click(screen.getAllByLabelText(/选择 A.html/)[1])
  fireEvent.click(screen.getByLabelText(/选择 B.html/))
  enter('替换为', '六月<1>')
  click('替换所选')
  expect(edit).toHaveBeenCalledTimes(1)
  expect(edit.mock.calls[0][1]).toBe(1)
  expect(edit.mock.calls[0][0].map((item: GlxSearchChange) => item.after)).toEqual([
    '<link rel="stylesheet" href="theme.css"><p>标题六月&lt;1&gt; <em>富文本</em></p><dialog>标题</dialog>',
    '<link rel="stylesheet" href="./theme.css"><h1 style="font-size:18px;color:#aaa">六月&lt;1&gt; &amp; 读数</h1>',
  ])
  expect(await screen.findByRole('status')).toHaveTextContent('已修改 2 份原件')
  click('改前值')
  fireEvent.click(screen.getByRole('button', { name: /本次打开期间.*B\.html/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'B.html', pageId: 'B', from: expect.any(Number) }))
})

it('edits a source declaration once across a subset, including a shared stylesheet and a global layer', () => {
  const project = fixture(), { entries } = searchIndex(project, false, [], 7)
  const scope = { pages: ['B'], shared: true }
  const colors = searchMatches(entries, { ...scope, query: '#aaa', kind: 'color' })
  expect(colors).toHaveLength(2)
  expect(colors.find(row => row.path === 'theme.css')?.extra).toBe(1)
  const changes = searchChanges(project, colors, '#147766')
  expect(changes.map(c => c.after)).toEqual([
    '<link rel="stylesheet" href="./theme.css"><h1 style="font-size:18px;color:#147766">标题 &amp; 读数</h1>',
    '/*#aaa*/:root{--brand:#147766} h1 { color:var(--brand); font-family: sans-serif !important }',
  ])
  const sizes = searchMatches(entries, { ...scope, query: '', kind: 'size' })
  expect(searchChanges(project, sizes, '24')[0].after).toContain('font-size:24px;color:#aaa')
  const fonts = searchMatches(entries, { ...scope, query: '', kind: 'font' })
  expect(searchChanges(project, fonts, 'Arial')[0].after).toContain('font-family: Arial !important')
  const lines = searchMatches(entries, { ...scope, query: '标题', kind: 'text' })
  expect(lines.map(line => line.path)).toEqual(['B.html', 'shared.html', 'locked.html'])
  expect(lines[1]).toMatchObject({ extra: 1, shared: true, reason: undefined })
  expect(searchChanges(project, [lines[1]], '标题二')).toHaveLength(1)
  expect(() => searchChanges(project, lines, '替换')).toThrow('不可批改')
  const program = searchMatches(entries, { kind: 'program', shared: false, query: '当前分支' })
  expect(program[0]).toMatchObject({ path: 'C.html', from: expect.any(Number) })
  expect(program[0].edit).toBeUndefined()
})

it('checks outlets per host and exports a report without mutating the work', async () => {
  const project = fixture()
  project.canvas.blocks[0].global = { layer: 'front', mode: 'only', pageIds: ['A'] }
  const exportBinary = vi.fn(async (_request: { extension: string; bytes: Uint8Array }) => ({ path: 'report.json' }))
  vi.stubGlobal('desktopAPI', { exportBinary })
  const locate = vi.fn(), edit = vi.fn()
  render(<GlxSearch open project={project} revision={1} pageId="B" initialMode="check" onClose={() => {}} onEdit={edit} onLocate={locate} />)
  fireEvent.click(screen.getByRole('button', { name: '导出清单' }))
  expect(await screen.findByText(/已导出至 report\.json/)).toBeTruthy()
  expect(exportBinary).toHaveBeenCalledTimes(1)
  const [report] = exportBinary.mock.calls[0]
  expect(report.extension).toBe('json')
  expect(JSON.parse(new TextDecoder().decode(report.bytes))).toMatchObject({
    修订: 1, 当前筛选: expect.arrayContaining([expect.objectContaining({ 原件: 'shared.html', 依据: expect.stringContaining('出口「detail」') })]),
  })
  fireEvent.click(screen.getByRole('button', { name: /出口「detail」/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'shared.html', pageId: 'A', blockId: 'shared' }))
  expect(edit).not.toHaveBeenCalled()
})

it('combines page and CSS colors in one transaction and forwards the current text to workspace search', async () => {
  const project = fixture()
  project.deck.background = { color: '#fafafa' }
  project.deck.pages[1].background = { color: '#aaa' }
  const edit = vi.fn(), work = vi.fn(), close = vi.fn()
  render(<GlxSearch open project={project} revision={2} pageId="B" onClose={close} onEdit={edit} onLocate={vi.fn()}
    commands={[{ label: '搜索工作空间文件', run: work }]} />)
  const button = (name: string) => screen.getByRole('button', { name })
  fireEvent.click(button('颜色'))
  fireEvent.click(button('#aaa'))
  fireEvent.click(button('全选颜色 2'))
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '#aa3344' } })
  fireEvent.click(button('替换所选'))
  expect(await screen.findByRole('status')).toHaveTextContent('已修改 1 份原件、1 处背景')
  expect(edit).toHaveBeenCalledWith([expect.objectContaining({ path: 'B.html' })], 2, [
    { op: 'page.update', pageId: 'B', patch: { background: { color: '#aa3344' } } },
  ])
  fireEvent.click(button('搜索工作空间文件'))
  expect(work).toHaveBeenCalledWith('#aaa')
})

it('保存工程色板与字体，跨页替换勾选的步骤、背景与共用层并一次撤销', async () => {
  const source = fixture()
  source.deck.pages.push(page('D'))
  source.deck.toc[0].pageIds.push('D')
  for (const p of source.deck.pages) source.files[p.path] = '<p style="color:#369">页面</p>'
  source.files['shared.html'] = '<b style="color:#369">共用</b>'
  source.deck.pages[0].background = { color: '#369' }
  source.canvas.states.push({ id: 'first', pageId: 'B', name: '起', initial: true, background: { color: '#369' } })
  const session = new ProjectEditSession(source)
  function Harness() {
    const [project, save] = useState(() => session.snapshot())
    return <GlxSearch open project={project} revision={session.revision} pageId="A" selectedPages={['A', 'B']}
      onClose={vi.fn()} onLocate={vi.fn()} onEdit={async (changes, expectedRevision, operations) => {
        const next = operations ? prepareProjectEdit(project, expectedRevision,
          { operationId: 'project-' + expectedRevision, expectedRevision, operations }).next : session.snapshot()
        for (const change of changes) next.files[change.path] = change.after
        session.commit(next, expectedRevision)
        save(session.snapshot())
      }}/>
  }
  render(<Harness/>)
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  click('字体')
  enter('替换为', 'Georgia')
  click('加入工程字体')
  await screen.findByRole('button', { name: '替换为 Georgia' })
  click('颜色')
  enter('替换为', '#dd1177')
  click('加入工程色板')
  await screen.findByRole('button', { name: '替换为 #dd1177' })
  enter('查找范围', 'chosen')
  enter('替换为', '')
  click('#369')
  expect(screen.queryByLabelText(/选择 D.html/)).toBeNull()
  expect(screen.getByLabelText(/选择 shared.html/)).toBeDisabled()
  fireEvent.click(screen.getByLabelText('允许修改共用原件'))
  click('全选颜色 5')
  click('替换为 #dd1177')
  expect(screen.getByLabelText('替换为')).toHaveValue('#dd1177')
  click('替换所选')
  expect(await screen.findByRole('status')).toHaveTextContent('已修改 3 份原件、2 处背景')
  const result = session.snapshot()
  expect(result.deck.palette).toEqual({ color: ['#dd1177'], font: ['Georgia'] })
  expect(result.deck.pages[0].background?.color).toBe('#dd1177')
  expect(result.canvas.states[0].background?.color).toBe('#dd1177')
  expect(result.files['D.html']).toBe(source.files['D.html'])
  expect(result.files['shared.html']).toContain('#dd1177')
  session.undo()
  expect(session.snapshot().files).toEqual(source.files)
  expect(session.snapshot().canvas.states).toEqual(source.canvas.states)
  expect(session.snapshot().deck.pages).toEqual(source.deck.pages)
})

it('propagates placement restrictions through reverse order, nested styles, duplicate references and cycles', () => {
  const project = fixture()
  project.files = {
    'ink.css': 'p{color:#147766}',
    'a.css': '@import "./ink.css"; h1{font-size:24px}',
    'nested/a.html': '<iframe src="../z.html"></iframe><link href="../a.css"><link href="../a.css?2">',
    'z.html': '<iframe src="nested/a.html"></iframe>',
    'A.html': '<iframe src="nested/a.html"></iframe>',
    'B.html': '<p>其他</p>',
  }
  project.canvas.blocks = [{ id: 'locked', pageId: 'B', frame, path: 'z.html', locked: true, shared: true }]
  const search = (shared: boolean) => searchMatches(searchIndex(parseProject(project), false, [], 1).entries,
    { kind: 'all', shared, pages: ['A'], query: '' }).filter(item => item.kind === 'size' || item.kind === 'color')
  const locked = search(true)
  expect(locked.map(r => r.path)).toEqual(['ink.css', 'a.css'])
  for (const row of locked) {
    expect(row.uses.map(p => p.pageId).sort()).toEqual(['A', 'B'])
    expect(row).toMatchObject({ reason: '包含锁定放置', extra: 1, shared: true })
    expect(() => searchChanges(project, [row], 'red')).toThrow('不可批改')
  }
  project.canvas.blocks[0].locked = false
  expect(search(false).every(row => !!row.reason)).toBe(true)
  expect(search(true).every(row => !row.reason)).toBe(true)
  // Deferring a large ancestor's body must not remove its placement restrictions.
  project.files['z.html'] = ' '.repeat(300_001) + project.files['z.html']
  project.canvas.blocks[0].locked = true
  const deferred = search(true)
  expect(deferred).toHaveLength(2)
  expect(deferred.every(row => row.reason === '包含锁定放置')).toBe(true)
})

it('maps encoded quotes back to the original attribute offsets after successive inline font and color changes', () => {
  const project = fixture()
  project.files['B.html'] = '<p style="font-family:Arial;color:#099">六月</p>'
  const change = (kind: 'font' | 'color', value: string) => {
    const rows = searchMatches(searchIndex(project, false, [], 1).entries, { kind, query: '', shared: false })
      .filter(row => row.path === 'B.html')
    expect(rows).toHaveLength(1)
    project.files['B.html'] = searchChanges(project, rows, value)[0].after
  }
  change('font', '"Noto Sans", sans-serif')
  change('color', '#456')
  expect(project.files['B.html']).toBe('<p style="font-family:&quot;Noto Sans&quot;, sans-serif;color:#456">六月</p>')
  change('font', 'Arial')
  expect(project.files['B.html']).toBe('<p style="font-family:Arial;color:#456">六月</p>')
})

it('locates the second raw occurrence in a draft and traces TSX and Vue references without replacing the draft', () => {
  const project = fixture(), locate = vi.fn(), edit = vi.fn()
  project.files['A.html'] = '<script type="module" src="/src/index.tsx"></script>'
  project.files['src/index.tsx'] = 'import VuePart from "./part.vue"; export const host = <VuePart/>'
  const part = '<template><p>读数</p></template>\n<script setup lang="ts">import { rows } from "./data"</script>'
  project.files['src/part.vue'] = part
  const path = 'src/data.ts', source = 'export const rows = [\r\n  "同名",\r\n  "同名"\r\n]'
  const drafts = { [path]: source }
  const { placements, dependencies } = searchIndex(project, false, [], 1, drafts)
  expect(placements.get(path)?.map(item => item.pageId)).toEqual(['A'])
  expect(dependencies.get('src/part.vue')).toEqual([expect.objectContaining({ path, from: part.indexOf('./data') })])
  render(<GlxSearch open project={project} drafts={drafts} revision={1} pageId="A"
    onClose={() => {}} onEdit={edit} onLocate={locate}/>)
  fireEvent.click(screen.getByRole('button', { name: '源码' }))
  fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: '同名' } })
  fireEvent.click(screen.getByRole('button', { name: /草稿.*第 3 行/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path, from: source.lastIndexOf('同名'), to: source.lastIndexOf('同名') + 2 }))
  expect(screen.queryByRole('button', { name: '替换所选' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '使用处' }))
  fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: path } })
  fireEvent.click(screen.getByRole('button', { name: /引用自 src\/part.vue/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'src/part.vue', from: part.indexOf('./data') }))
  expect(edit).not.toHaveBeenCalled()
})

it('distinguishes human changes from agent edits and keeps a verified location after another file changes', () => {
  const project = fixture(), locate = vi.fn()
  const ui = (revision: number, actor: 'human' | 'agent', files: typeof project.files) =>
    <GlxSearch open project={{ ...project, files }} revision={revision} pageId="A"
      undoHead={{ actor, operationId: 'change-' + revision }} onClose={() => {}} onEdit={vi.fn()} onLocate={locate}/>
  const root = render(ui(1, 'human', project.files))
  const files = { ...project.files, 'A.html': '<p>手动改写</p>' }
  root.rerender(ui(2, 'human', files))
  root.rerender(ui(3, 'agent', { ...files, 'B.html': '<p>其他改写</p>' }))
  fireEvent.click(screen.getByRole('button', { name: '手改' }))
  expect(screen.queryByText(/其他改写/)).toBeNull()
  fireEvent.click(screen.getAllByRole('button', { name: /本次打开期间.*A.html/ })[0])
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'A.html', from: expect.any(Number) }))
})

it('finds a saved placement adjustment without crediting other placements of its original', () => {
  const project = fixture()
  const block = project.canvas.blocks.find(item => item.id === 'locked')!
  block.adjusted = { x: 130 }
  block.frame.x = 100 / 3
  project.canvas.blocks.push({ ...block, id: 'elsewhere', pageId: 'A', adjusted: undefined })
  const { entries } = searchIndex(project, false, [], 0)
  const [hit] = searchMatches(entries, { query: '横坐标', kind: 'manual', shared: false })
  expect(hit?.places.map(p => p.pageId)).toEqual(['B'])
  expect(hit?.value).toBe('locked.html · 130 → 33.33')
  expect(block.frame.x).toBe(100 / 3)
})

it('finds retained local edits after reopening and follows them to the right original', () => {
  const project = fixture(), locate = vi.fn()
  const text = '<script type="application/json" id="gl-live-text">[{"selector":"#s","index":0,"before":"基准","after":"替换后"}]</script>'
  const html = writeLiveStyle('<head></head>\n<p id="s">基准</p>' + text, { selector: '#s' }, { rotate: '14deg' })
  project.files['A.html'] = html
  render(<GlxSearch open project={project} revision={0} pageId="A" onClose={vi.fn()} onEdit={vi.fn()} onLocate={locate} />)
  fireEvent.click(screen.getByRole('button', { name: '手改' }))
  fireEvent.click(screen.getByRole('button', { name: /局部样式.*14deg/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'A.html', from: html.indexOf('#s{') }))
  fireEvent.click(screen.getByRole('button', { name: /仅此处.*替换后/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'A.html', from: html.indexOf('"selector"') }))
  fireEvent.click(screen.getByRole('button', { name: '改前值' }))
  expect(screen.getByRole('button', { name: /仅此处.*基准/ })).toBeDefined()
})

it('finds each local caption and rotation at its own source entry when a program reuses the slot', () => {
  const project = fixture()
  const rows = ['First', 'Second'].map((name, i) => ({ selector: '.message', index: 0,
    before: name + ' <note>', after: name + ' amended', guard: { view: { selector: '#counter', text: (i + 1) + ' / 2' } } }))
  let source = writeHtmlTextOverrides('<head></head><body></body>', rows)
  for (const [i, row] of rows.entries()) source = writeLiveStyle(source, row, { rotate: (20 + i) + 'deg' })
  project.files['A.html'] = source
  const { entries } = searchIndex(project, false, [], 0)
  const range = (query: string) => {
    const [hit] = searchMatches(entries, { kind: 'manual', query, shared: false })
    return source.slice(hit.from, hit.to)
  }
  expect(range('Second amended')).toContain('"after":"Second amended"')
  expect(range('21deg')).toContain('"text":"2 / 2"')
})

it('checks referenced originals, current binding fields and actual errors of only the current preview', () => {
  const project = fixture(), locate = vi.fn()
  const source = '<p>内容</p>\n<img src="img/missing.png"><script src="https://example.org/index.js"></script>'
  project.files['A.html'] = source
  project.files['cells.xlsx'] = new Uint8Array()
  project.bindings.links.push({ id: 'bind', from: { path: 'cells.xlsx', sheet: '读数', field: 'C1' }, to: { path: 'A.html', field: 'count' } })
  const preview = document.createElement('div')
  preview.innerHTML = '<div class="glx-live-host" data-path="A.html"><iframe class="glx-frame"></iframe></div>'
  const frame = preview.querySelector('iframe')!
  for (let i = 0; i < 2; i++) notePreviewIssue(frame, source, '绘制失败')
  const ui = () => <GlxSearch open initialMode="check" project={{ ...project }} revision={1} pageId="A"
    previewRoot={{ current: preview }} onClose={vi.fn()} onEdit={vi.fn()} onLocate={locate} />
  const app = render(ui())
  expect(screen.getAllByText(/绘制失败/)).toHaveLength(1)
  expect(screen.getByText(/联动字段失配/)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: /missing.png.*第 2 行/ }))
  expect(locate).toHaveBeenCalledWith(expect.objectContaining({ path: 'A.html', from: source.indexOf('src=') }))
  expect(screen.queryByText(/example.org/)).toBeNull()
  project.files['A.html'] = '<p id="count">0</p>'
  app.rerender(ui())
  expect(screen.queryByText(/绘制失败|联动字段失配|missing.png/)).toBeNull()
})

it('only includes an initially hidden occurrence in a bulk edit after explicit selection', async () => {
  const project = fixture(), edit = vi.fn()
  project.files['A.html'] = '<p>正文</p><dialog>正文</dialog><iframe hidden src="C.html"></iframe>'
  project.files['C.html'] = '<p>正文</p>'
  render(<GlxSearch open project={project} revision={1} pageId="A" onClose={() => {}} onEdit={edit} onLocate={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('查找工程内容'), { target: { value: '正文' } })
  fireEvent.click(screen.getByRole('button', { name: '全选正文 1' }))
  const [plain, hidden] = screen.getAllByLabelText(/选择 A.html/)
  expect(plain).toBeChecked()
  expect(hidden).not.toBeChecked()
  expect(screen.getByLabelText(/选择 C.html/)).not.toBeChecked()
  fireEvent.click(hidden)
  fireEvent.change(screen.getByLabelText('替换为'), { target: { value: '内容' } })
  fireEvent.click(screen.getByRole('button', { name: '替换所选' }))
  expect(await screen.findByRole('status')).toHaveTextContent('已修改 1 份原件')
  expect(edit.mock.calls[0][0][0].after).toBe('<p>内容</p><dialog>内容</dialog><iframe hidden src="C.html"></iframe>')
})
