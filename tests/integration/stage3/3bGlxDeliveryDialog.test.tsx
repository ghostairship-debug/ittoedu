// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { GlxDeliveryDialog } from '../../../src/renderer/glx/GlxDeliveryDialog'
import { parseProject } from '../../../src/core/v2/guolingProject'
import { glxDeliveryRequestSchema, type GlxDeliveryRequest } from '../../../src/shared/workbench/glxDelivery'
import { legacyHtml } from '../../helpers/legacyHtml'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function setup(protectedByPassword = false) {
  const deliver = vi.fn<(request: GlxDeliveryRequest) => Promise<{ path: string; warnings?: string[] } | null>>()
    .mockResolvedValue(null)
  const onClose = vi.fn()
  render(<GlxDeliveryDialog files={['.guoling/deck.json', '入口.html', '资料/测算.xlsx']} protectedByPassword={protectedByPassword}
    onClose={onClose} deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  return { onClose, deliver }
}

const choose = (name: string) => fireEvent.click(screen.getByRole('radio', { name }))
const enter = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const submit = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

function orderedPages() {
  const pages = ['开场', '详情', '内部通知', '入口'].map((title, i) => ({
    title, id: 'p' + (i + 1), path: title + '.html', width: 1024, height: 576,
  }))
  return parseProject({
    manifest: { schemaVersion: 2, projectId: 'scope', title: '说明', entry: '开场.html' },
    files: { '开场.html': '介绍', '详情.html': '详情', '内部通知.html': '内部通知', '入口.html': '<b data-jump="p3">打开</b>',
      '程序.html': '<main>独立程序</main>', '表.xlsx': new Uint8Array() },
    deck: { pages, toc: [{ pageIds: pages.map(page => page.id) }] }, bindings: { links: [] },
    canvas: { blocks: [], states: [], cameras: [
      { id: 'detail', name: '局部', pageId: 'p2', viewport: { x: 20, y: 100, w: 200, h: 200 } },
    ] },
  })
}

it('keeps the ordered subset, entry and repair when locating the original, without changing authored routes', async () => {
  const project = orderedPages()
  const onLocate = vi.fn(), deliver = vi.fn().mockResolvedValue(null)
  const view = (open: boolean, revision: number) => <GlxDeliveryDialog project={project} protectedByPassword={false}
    files={Object.keys(project.files)} onClose={vi.fn()} onLocate={onLocate} open={open} revision={revision}
    deliver={request => deliver(revision, glxDeliveryRequestSchema.parse(request))} />
  const ui = render(view(true, 7))
  choose('指定页面')
  const actions = screen.getByRole('button', { name: '导出网页' }).closest('footer')!
  expect(within(actions).getByRole('status')).toHaveTextContent('请勾选要交付的页面')
  for (const n of [4, 2]) fireEvent.click(screen.getByRole('checkbox', { name: '选择第 ' + n + ' 页' }))
  expect(within(actions).getByRole('status')).toHaveTextContent('请处理范围外的跳转目标')
  expect(screen.getByLabelText('交付入口')).toHaveValue('p4')
  expect(screen.getByRole('button', { name: '导出网页' })).toBeDisabled()
  submit('第 2 页上移')
  expect(screen.getByLabelText('交付入口')).toHaveValue('p2')
  enter('交付入口', 'p4')
  enter('处理范围外目标 · 内部通知', 'page:p2')
  expect(actions).toHaveTextContent('仅交付所选 2 页')
  submit('定位原稿')
  expect(onLocate).toHaveBeenCalledWith('p4', undefined)
  ui.rerender(view(false, 7))
  ui.rerender(view(true, 8))
  expect(screen.getByLabelText('交付入口')).toHaveValue('p4')
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith(8, { type: 'reader', profile: 'safe',
    scope: { pageIds: ['p2', 'p4'], entryPageId: 'p4', redirects: { p3: 'p2' } } })
  expect(project.files['入口.html']).toContain('data-jump="p3"')
  choose('独立程序')
  enter('选择程序', '程序.html')
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith(8, { type: 'reader', profile: 'safe', scope: { programPath: '程序.html' } })
})

it('hands off editable Office originals and prints a selected camera without blocking on reader links or preview', async () => {
  const project = orderedPages()
  const deliver = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ path: '局部.pdf', pageCount: 1 })
  render(<GlxDeliveryDialog files={Object.keys(project.files)} sourcePath="表.xlsx" project={project}
    selectedPages={['p4', 'p2']} protectedByPassword={false} onClose={vi.fn()}
    deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  choose('单个原件')
  expect(screen.getByLabelText('选择原件')).toHaveValue('表.xlsx')
  submit('导出原件')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出原件' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith({ type: 'original', sourcePath: '表.xlsx' })
  choose('读者网页')
  choose('打印 / PDF')
  choose('指定页面')
  submit('使用已选页')
  enter('打印取景', 'detail')
  enter('方向', 'portrait')
  enter('纸型', 'A3')
  enter('适配方式', 'cover')
  expect(screen.getByText(/超出纸面的部分会被裁切/)).toBeVisible()
  submit('导出 PDF')
  expect(await screen.findByText('局部.pdf')).toBeVisible()
  expect(deliver).toHaveBeenCalledTimes(2)
  expect(deliver).toHaveBeenLastCalledWith({ type: 'print', output: 'pdf', fit: 'cover', paper: 'A3',
    landscape: false, cameraId: 'detail', scope: { pageIds: ['p4', 'p2'], entryPageId: 'p4' } })
})

it('exports a chosen slide shot, resets the crop for Word, and locates static and missing content before publication', async () => {
  const project = orderedPages()
  project.files['theme.css'] = '@media print{nav{display:none}}.hero{background:url(https://assets.example.net/hero.png)}'
  project.files['开场.html'] = legacyHtml('<link rel="stylesheet" href="theme.css"><img src="https://example.net/diagram.png">', {
    lost: { kind: 'text', binding: { kind: 'dom', baseline: '已删',
      path: [{ tag: 'body', index: 1 }, { tag: 'aside', index: 3 }] }, overrides: { text: '旧文字' } },
  })
  project.files['交互.html'] = '<canvas id="board"></canvas><button aria-label="刷新结果">更新</button>'
  project.canvas.blocks.push({ id: 'board', pageId: 'p2', path: '交互.html', name: '演示板', shared: false,
    frame: { x: 0, y: 0, w: 160, h: 140, z: 1 } })
  const deliver = vi.fn().mockResolvedValue(null), onLocate = vi.fn(), onClose = vi.fn()
  render(<GlxDeliveryDialog project={project} files={Object.keys(project.files)} protectedByPassword={false}
    onClose={onClose} onLocate={onLocate} deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  fireEvent.click(screen.getByText(/交付差异/))
  expect(screen.getByText(/1 处旧手改/)).toHaveTextContent('assets.example.net')
  choose('打印 / PDF')
  expect(screen.getByText(/原件有打印样式/)).toHaveTextContent('重新排版')
  choose('演示文稿 PPTX')
  enter('幻灯片取景', 'detail')
  expect(screen.queryByText(/1 处旧手改/)).toBeNull()
  expect(screen.getByText(/画布「board」合入底图/)).toHaveTextContent('刷新结果')
  submit('导出 PPTX')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出 PPTX' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining({ output: 'pptx', cameraId: 'detail' }))
  choose('讲义 DOCX')
  enter('方向', 'portrait')
  submit('导出 DOCX')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出 DOCX' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining({ output: 'docx', landscape: false, cameraId: undefined }))
  submit('定位并修改 · 详情 / 演示板')
  expect(onLocate).toHaveBeenCalledWith('p2', 'board')
  expect(onClose).toHaveBeenCalledOnce()
})

it('explains the active format when an earlier print crop is outside the selected pages', () => {
  const project = orderedPages()
  render(<GlxDeliveryDialog files={Object.keys(project.files)} project={project} protectedByPassword={false}
    onClose={vi.fn()} deliver={vi.fn()} />)
  choose('打印 / PDF')
  enter('打印取景', 'detail')
  choose('指定页面')
  fireEvent.click(screen.getByRole('checkbox', { name: '选择第 1 页' }))
  expect(screen.getByRole('status')).toHaveTextContent('请重新选择取景')
  choose('离线网页')
  choose('增强档')
  fireEvent.click(screen.getByRole('checkbox', { name: '限制文本选择和复制' }))
  expect(screen.getByRole('status')).toHaveTextContent('请开启复制限制或填写一种水印')
  enter('可见水印', '作者')
  expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled()
})

it('changes reader turns only by explicit project edit and retains the ordered export and reading choices', async () => {
  const project = orderedPages()
  project.deck.navigation = 'authored'
  const deliver = vi.fn().mockResolvedValue(null), onClose = vi.fn()
  let finish!: () => void
  const onReaderNavigation = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
  const view = (draft: typeof project) => <GlxDeliveryDialog project={draft} files={Object.keys(project.files)}
    protectedByPassword={false} onClose={onClose} deliver={deliver} onReaderNavigation={onReaderNavigation} />
  const ui = render(view(project))
  const turns = () => screen.getByRole('checkbox', { name: '显示读者翻页（全工程）' })
  expect(turns()).not.toBeChecked()
  expect(turns()).toHaveAccessibleDescription(/立即修改当前稿.*可在工程中撤销/)
  expect(screen.getByText('由作品控制页面跳转')).toBeVisible()
  expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled()
  choose('指定页面')
  fireEvent.click(screen.getByLabelText('选择第 2 页'))
  expect(screen.queryByRole('checkbox', { name: /显示读者翻页/ })).toBeNull()
  fireEvent.click(screen.getByLabelText('选择第 1 页'))
  enter('交付入口', 'p1')
  fireEvent.click(screen.getByLabelText(/允许读者在本机保存进度/))
  expect(onReaderNavigation).not.toHaveBeenCalled()
  fireEvent.click(turns())
  expect(onReaderNavigation).toHaveBeenCalledWith('linear')
  expect(screen.getByRole('button', { name: '正在更新工程…' })).toBeDisabled()
  expect(deliver).not.toHaveBeenCalled()
  ui.rerender(view({ ...project, deck: { ...project.deck, navigation: 'linear' } }))
  finish()
  await waitFor(() => expect(turns()).toBeEnabled())
  expect(turns()).toBeChecked()
  expect(turns()).toHaveFocus()
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '取消' })).toBeEnabled())
  expect(deliver).toHaveBeenCalledWith({ type: 'reader', profile: 'safe', readerProgress: true,
    scope: { pageIds: ['p2', 'p1'], entryPageId: 'p1' } })
  submit('取消')
  expect(onClose).toHaveBeenCalledOnce()
  expect(onReaderNavigation).toHaveBeenCalledOnce()
  ui.rerender(view(project))
  expect(turns()).not.toBeChecked()
})

it('keeps the saved navigation when an edit fails and excludes print and shared program turns', async () => {
  const project = orderedPages()
  const onReaderNavigation = vi.fn().mockRejectedValue(new Error('工程已更新，请重新核对。'))
  const view = () => <GlxDeliveryDialog project={project} files={Object.keys(project.files)} protectedByPassword={false}
    onClose={vi.fn()} deliver={vi.fn()} onReaderNavigation={onReaderNavigation} />
  const ui = render(view())
  const turns = screen.getByRole('checkbox', { name: /显示读者翻页/ })
  expect(turns).toBeChecked()
  fireEvent.click(turns)
  expect(onReaderNavigation).toHaveBeenCalledWith('authored')
  expect(await screen.findByRole('alert')).toHaveTextContent('工程已更新')
  expect(turns).toBeChecked()
  submit('关闭提示')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled()
  choose('打印 / PDF')
  expect(screen.queryByRole('checkbox', { name: /显示读者翻页/ })).toBeNull()
  choose('离线网页')
  project.deck.pages[0].view = { kind: 'program', group: 'intro', index: 0 }
  ui.rerender(view())
  expect(screen.queryByRole('checkbox', { name: /显示读者翻页/ })).toBeNull()
})

it('only preloads all pages when requested by the author for a multi-page export', async () => {
  const project = orderedPages()
  const deliver = vi.fn().mockResolvedValue(null)
  render(<GlxDeliveryDialog files={Object.keys(project.files)} project={project} protectedByPassword={false}
    onClose={vi.fn()} deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  const preload = screen.getByRole('checkbox', { name: /打开时加载所有页面/ })
  expect(preload).not.toBeChecked()
  fireEvent.click(preload)
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(deliver).toHaveBeenCalledWith({ type: 'reader', profile: 'safe', preloadPages: true })
  choose('打印 / PDF')
  expect(screen.queryByRole('checkbox', { name: /打开时加载所有页面/ })).toBeNull()
})

it('仅在作者打开进度选项后交付存档能力，切换到打印不夹带读者设置', async () => {
  const project = orderedPages()
  const deliver = vi.fn().mockResolvedValue(null)
  render(<GlxDeliveryDialog files={Object.keys(project.files)} project={project} protectedByPassword={false}
    onClose={vi.fn()} deliver={request => deliver(glxDeliveryRequestSchema.parse(request))} />)
  const progress = screen.getByRole('checkbox', { name: /允许读者在本机保存进度/ })
  expect(progress).not.toBeChecked()
  fireEvent.click(progress)
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(deliver).toHaveBeenCalledWith({ type: 'reader', profile: 'safe', readerProgress: true })
  choose('打印 / PDF')
  expect(screen.queryByRole('checkbox', { name: /允许读者在本机保存进度/ })).toBeNull()
  submit('导出 PDF')
  await waitFor(() => expect(deliver).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'print', output: 'pdf' })))
})

it('retains choices after cancelling the native picker and reports an enhanced reader fallback', async () => {
  const { deliver, onClose } = setup()
  const packageHint = screen.getByText(/保存窗口.*文件类型.*网页与媒体压缩包.*ZIP/)
  expect(packageHint).toBeVisible()
  expect(packageHint).toHaveTextContent(/如有配套媒体文件夹.*HTML 一起发送/)
  submit('导出网页')
  await waitFor(() => expect(screen.getByRole('button', { name: '导出网页' })).toBeEnabled())
  expect(onClose).not.toHaveBeenCalled()
  expect(deliver).toHaveBeenCalledWith({ type: 'reader', profile: 'safe' })
  choose('增强档')
  enter('可见水印', '作者')
  enter('隐形水印', '编号A')
  deliver.mockResolvedValueOnce({ path: 'D:\\交付\\阅读.zip', warnings: ['自检失败，已回退安全档'] })
  submit('导出网页')
  expect(await screen.findByText('自检失败，已回退安全档')).toBeVisible()
  expect(screen.getByText('已导出读者网页包')).toBeVisible()
  expect(screen.getByText('D:\\交付\\阅读.zip')).toBeVisible()
  expect(deliver).toHaveBeenLastCalledWith({ type: 'reader', profile: 'enhanced',
    protection: { preventCopy: true, visibleWatermark: '作者', invisibleWatermark: '编号A' } })
  submit('完成')
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps an existing password-protected project protected by default and requires matching passphrases', async () => {
  const { deliver } = setup(true)
  choose('可编辑工程')
  expect(screen.getByRole('radio', { name: '口令保护' })).toBeChecked()
  expect(screen.getByText(/口令遗忘后无法找回/)).toBeVisible()
  enter('设置口令', ' x ')
  enter('确认口令', 'x')
  expect(screen.getByRole('alert')).toHaveTextContent('不一致')
  expect(screen.getByRole('button', { name: '另存工程' })).toBeDisabled()
  enter('确认口令', ' x ')
  submit('另存工程')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存工程' })).toBeEnabled())
  expect(deliver).toHaveBeenCalledWith({ type: 'project', passphrase: ' x ' })
  choose('普通工程')
  expect(screen.getByText(/取消口令保护/)).toBeVisible()
  submit('另存工程')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存工程' })).toBeEnabled())
  expect(deliver).toHaveBeenLastCalledWith({ type: 'project', passphrase: null })
})

it('pauses autosave only while preparing to rebind the project and retries without retaining a password', async () => {
  vi.stubGlobal('desktopAPI', { documents: { saveIndependentCopy: vi.fn() } })
  const preparing = vi.fn(), deliver = vi.fn().mockRejectedValue(new Error('保存位置不可用'))
  const dialog = (open: boolean, retryProject?: { locked: boolean }) => <GlxDeliveryDialog open={open}
    files={['入口.html']} protectedByPassword={false} documentId="draft" epoch="one"
    onPreparingProject={preparing} retryProject={retryProject} onClose={vi.fn()} deliver={deliver} />
  const view = render(dialog(true))
  expect(preparing).not.toHaveBeenCalled()
  choose('可编辑工程')
  expect(preparing).toHaveBeenLastCalledWith(true)
  choose('独立副本')
  expect(preparing).toHaveBeenLastCalledWith(false)
  choose('另存并继续编辑')
  choose('口令保护')
  enter('设置口令', 'temporary')
  enter('确认口令', 'temporary')
  submit('另存工程')
  expect(await screen.findByRole('alert')).toHaveTextContent('保存位置不可用')
  expect(screen.getByLabelText('设置口令')).toHaveValue('')
  expect(screen.getByLabelText('确认口令')).toHaveValue('')
  expect(preparing).toHaveBeenLastCalledWith(true)
  choose('普通工程')
  choose('读者网页')
  expect(preparing).toHaveBeenLastCalledWith(false)
  view.rerender(dialog(false))
  view.rerender(dialog(true, { locked: true }))
  expect(preparing).toHaveBeenLastCalledWith(true)
  expect(screen.getByRole('radio', { name: '口令保护' })).toBeChecked()
  expect(screen.getByRole('button', { name: '另存工程' })).toBeDisabled()
  view.rerender(dialog(false))
  expect(preparing).toHaveBeenLastCalledWith(false)
  expect(deliver).toHaveBeenCalledOnce()
})

it('shows the filename first and keeps distinct paths for same-named originals', async () => {
  const deliver = vi.fn().mockResolvedValue(null)
  const fullPath = '插图/封面.png'
  render(<GlxDeliveryDialog files={['web/123/入口.html', '备选/封面.png', fullPath]} protectedByPassword={false}
    onClose={vi.fn()} deliver={deliver} />)
  choose('单个原件')
  expect(screen.getByRole('option', { name: '入口.html' })).toHaveValue('web/123/入口.html')
  expect(screen.getByRole('option', { name: '封面.png · 备选' })).toHaveValue('备选/封面.png')
  expect(screen.getByRole('option', { name: '封面.png · 插图' })).toHaveValue(fullPath)
  enter('选择原件', fullPath)
  expect(screen.getByLabelText('选择原件')).toHaveAttribute('title', fullPath)
  submit('导出原件')
  await waitFor(() => expect(deliver).toHaveBeenCalledWith({ type: 'original', sourcePath: fullPath }))
})

it('passes only the selected original and keeps a failed delivery open', async () => {
  const { deliver, onClose } = setup()
  choose('单个原件')
  expect(screen.getAllByRole('option')).toHaveLength(2)
  enter('选择原件', '资料/测算.xlsx')
  deliver.mockRejectedValueOnce(new Error('目标文件已存在'))
  submit('导出原件')
  expect(await screen.findByRole('alert')).toHaveTextContent('目标文件已存在')
  expect(deliver).toHaveBeenCalledWith({ type: 'original', sourcePath: '资料/测算.xlsx' })
  expect(glxDeliveryRequestSchema.safeParse({ type: 'original', sourcePath: '入口.html', passphrase: 'x' }).success).toBe(false)
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByLabelText('选择原件')).toHaveValue('资料/测算.xlsx')
  submit('重新交付')
  await waitFor(() => expect(deliver).toHaveBeenCalledTimes(2))
  expect(deliver).toHaveBeenLastCalledWith({ type: 'original', sourcePath: '资料/测算.xlsx' })
  await waitFor(() => expect(screen.getByRole('button', { name: '导出原件' })).toBeEnabled())
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})

it('locates a shared original without guessing a placement and retries against the repaired revision', async () => {
  const project = parseProject({
    manifest: { schemaVersion: 2, projectId: 'demo', title: '经营简报', entry: '入口.html' },
    files: { '入口.html': '<p>概览</p>', '详情.html': '<p>详情</p>', '表.xlsx': new Uint8Array(), '资料/表.xlsx': new Uint8Array() },
    deck: { pages: ['入口', '详情'].map(title => ({ id: title, title, path: title + '.html', width: 100, height: 100 })),
      toc: [{ pageIds: ['入口', '详情'] }] },
    canvas: { blocks: ['表.xlsx', '资料/表.xlsx', '资料/表.xlsx'].map((path, i) => ({ path, pageId: i === 2 ? '详情' : '入口',
      id: '对象' + i, frame: { x: 0, y: 0, w: 50, h: 50, z: i } })), cameras: [], states: [] },
    bindings: { links: [] },
  })
  const onClose = vi.fn(), onLocate = vi.fn(), onBindings = vi.fn()
  const submitDraft = vi.fn().mockRejectedValueOnce(new Error('网页导出未完成：请选择公开格。\n相关原件 · 资料/表.xlsx\n请修正后重新交付。'))
    .mockResolvedValue({ path: 'D:/简报.html' })
  const view = (open: boolean, revision: number, dirty = true) => <GlxDeliveryDialog open={open} files={Object.keys(project.files)}
    project={project} revision={revision} dirty={dirty} protectedByPassword={false} onClose={onClose} onBindings={onBindings} onLocate={onLocate}
    deliver={request => submitDraft(revision, request)} />
  const ui = render(view(true, 6))
  expect(screen.getByText(/含未保存修改/)).toBeVisible()
  expect(screen.getByText(/全作 2 页/)).toHaveTextContent('入口「入口」')
  choose('增强档')
  enter('可见水印', '本月')
  submit('导出网页')
  expect(await screen.findByRole('alert')).toHaveTextContent('资料/表.xlsx')
  expect(screen.getAllByRole('button', { name: /定位到/ })).toHaveLength(2)
  expect(screen.getByRole('button', { name: '检查公开单元格' })).toBeVisible()
  submit('定位到第 2 页 · 详情 / 对象2')
  expect(onLocate).toHaveBeenCalledWith('详情', '对象2')
  expect(onClose).toHaveBeenCalledOnce()
  ui.rerender(view(false, 6))
  expect(screen.queryByRole('dialog')).toBeNull()
  ui.rerender(view(true, 7))
  expect(screen.getByLabelText('可见水印')).toHaveValue('本月')
  submit('导出网页')
  expect(await screen.findByText('D:/简报.html')).toBeVisible()
  expect(submitDraft).toHaveBeenLastCalledWith(7, { type: 'reader', profile: 'enhanced', protection: { preventCopy: true, visibleWatermark: '本月' } })
  const receipt = screen.getByRole('status')
  expect(receipt).toHaveTextContent('已导出读者网页副本')
  expect(receipt).toHaveTextContent('工程仍有未保存的修改')
  ui.rerender(view(true, 7, false))
  expect(receipt).not.toHaveTextContent(/未保存|重新导出/)
  ui.rerender(view(true, 8, false))
  expect(receipt).toHaveTextContent('导出后工程有改动')
  expect(receipt).toHaveTextContent('D:/简报.html')
  expect(receipt).not.toHaveTextContent('未保存')
})

it('embeds only the checked Office source in the live project without saving a separate copy', async () => {
  const previewOfficeCopy = vi.fn(async () => ({
    revision: 4, skipped: [], groups: ['甲', '乙'].map(id => ({ id, kind: 'include', source: 'A.glx', refresh: id === '乙',
      embedded: { projectId: 'A', assetId: id + '/报名.xlsx', name: '报名.xlsx' },
      consumers: [{ document: '通知.docx', count: 2, locations: ['正文'] }] })),
  }))
  const saveIndependentCopy = vi.fn(), onEmbedOffice = vi.fn(async () => {}), deliver = vi.fn()
  vi.stubGlobal('desktopAPI', { documents: { previewOfficeCopy, saveIndependentCopy } })
  render(<GlxDeliveryDialog files={['通知.docx']} protectedByPassword={false} documentId="active" epoch="one"
    revision={4} workspaceDirectory="D:/数据" onEmbedOffice={onEmbedOffice} onClose={vi.fn()} deliver={deliver} />)
  choose('可编辑工程')
  choose('嵌入当前稿')
  const apply = screen.getByRole('button', { name: '将所选外链嵌入当前稿' })
  expect(apply).toBeDisabled()
  const refresh = await screen.findByRole('checkbox', { name: /按来源更新下列文字并嵌入.*乙\/报名.xlsx/ })
  expect(refresh).not.toBeChecked()
  fireEvent.click(refresh)
  expect(screen.getByRole('checkbox', { name: /甲\/报名.xlsx/ })).not.toBeChecked()
  fireEvent.click(apply)
  expect(await screen.findByText('当前稿已嵌入 2 处引用')).toBeVisible()
  expect(onEmbedOffice).toHaveBeenCalledExactlyOnceWith({ selected: ['乙'], directory: 'D:/数据' })
  expect(saveIndependentCopy).not.toHaveBeenCalled()
  expect(deliver).not.toHaveBeenCalled()
})

it('saves an independent project without implicit external files and revalidates selected Office sources after changes', async () => {
  const preview = {
    revision: 4,
    groups: [
      { id: 'inside', source: '旧预算.xlsx', kind: 'embedded', consumers: [{ document: '报告.docx', count: 1, locations: ['首段'] }] },
      { id: 'extra', source: '外部.xlsx', kind: 'include', consumers: [{ document: '周报.pptx', count: 2, locations: ['第二页'] }] },
    ],
    skipped: [{ document: '周报.pptx', count: 1, source: '备注.docx', reason: '引用值不同' }],
  }
  const previewOfficeCopy = vi.fn().mockResolvedValueOnce(preview).mockResolvedValue({ ...preview, revision: 5 })
  const saveIndependentCopy = vi.fn().mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ path: 'D:/新工程.glx', detached: 0, converted: 2, remaining: 1 })
  vi.stubGlobal('desktopAPI', { documents: { previewOfficeCopy, saveIndependentCopy } })
  const deliver = vi.fn()
  const dialog = (revision: number) => <GlxDeliveryDialog files={['报告.docx', '周报.pptx']} protectedByPassword
    documentId="active" epoch="one" revision={revision} workspaceDirectory="D:/资料" onClose={vi.fn()} deliver={deliver} />
  const view = render(dialog(4))
  const types = within(screen.getByRole('radiogroup', { name: '交付内容' }))
  expect(types.getAllByRole('radio')).toHaveLength(3)
  expect(screen.queryByRole('radio', { name: '独立副本' })).not.toBeInTheDocument()
  choose('可编辑工程')
  expect(screen.getByRole('radio', { name: '另存并继续编辑' })).toBeChecked()
  enter('设置口令', 'temporary')
  choose('独立副本')
  expect(types.getByRole('radio', { name: '可编辑工程' })).toBeChecked()
  expect(screen.queryByLabelText('设置口令')).not.toBeInTheDocument()
  expect(await screen.findByText(/引用值不同/)).toBeVisible()
  expect(previewOfficeCopy).toHaveBeenCalledWith('active', 'one', 'D:/资料')
  expect(screen.getByText(/仍需原口令/)).toBeVisible()
  expect(screen.getByRole('checkbox', { name: /复用已有原件/ })).not.toBeChecked()
  const include = () => screen.getByRole('checkbox', { name: /收录完整原件.*外部.xlsx/ })
  expect(include()).not.toBeChecked()
  submit('另存独立副本')
  await waitFor(() => expect(screen.getByRole('button', { name: '另存独立副本' })).toBeEnabled())
  expect(saveIndependentCopy).toHaveBeenCalledWith('active', 'one')
  fireEvent.click(include())
  view.rerender(dialog(5))
  expect(screen.getByRole('button', { name: '另存独立副本' })).toBeDisabled()
  submit('重新核对')
  await waitFor(() => expect(include()).not.toBeChecked())
  fireEvent.click(include())
  submit('另存独立副本')
  expect(await screen.findByText('D:/新工程.glx')).toBeVisible()
  expect(screen.getByRole('status')).toHaveTextContent('已转换 2 处引用，仍有 1 处外部引用')
  expect(saveIndependentCopy).toHaveBeenLastCalledWith('active', 'one', { revision: 5, directory: 'D:/资料', selected: ['extra'] })
  expect(deliver).not.toHaveBeenCalled()
})
