import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceFilesTree } from '../../src/renderer/lessonWorkspace/view/WorkspaceFilesTree'
import { WorkspaceVersionsDialog } from '../../src/renderer/lessonWorkspace/view/WorkspaceVersionsDialog'
import type { WorkspaceFilesAPI, WorkspaceFilesRequest } from '../../src/shared/workbench/workspaceFiles'
import type { WorkspaceVersionRelation, WorkspaceVersionSources, WorkspaceVersionsRequest } from '../../src/shared/workbench/workspaceVersions'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

const button = (name: string) => screen.getByRole('button', { name })
const entry = (name: string, kind = 'file') => ({ name, kind, entryId: name, status: 'accessible' })

async function mount(withHistory = false, sources?: (commit: string) => Promise<WorkspaceVersionSources>) {
  const requests: WorkspaceVersionsRequest['request'][] = []
  const entries = [entry('春游.glx'), entry('报名.xlsx')]
  const saved = { name: '家长版', commit: 'a'.repeat(40), createdAt: '2026-12-15T08:00:00Z',
    files: entries.map(item => ({ path: item.name, bytes: 1024, blob: 'b'.repeat(40) })) }
  const original = { name: '试讲稿', commit: 'c'.repeat(40), createdAt: '2026-12-12T08:00:00Z',
    files: [{ path: '报名.xlsx', bytes: 1024, blob: 'e'.repeat(40) }, { path: '说明.docx', bytes: 1024, blob: 'f'.repeat(40) }] }
  const history = withHistory ? [saved, original, { ...saved, name: '第一版', commit: 'd'.repeat(40) }] : [saved]
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'root') return { workspaceId: input.directory, rootEntryId: 'root', resolvedPath: input.directory }
    if (input.type === 'watch' || input.type === 'unwatch') return {}
    if (input.type === 'list') return { entries: [...entries] }
    if (input.type === 'resolve') return { resolvedPath: input.entryId }
    if (input.type !== 'workspace-versions') throw new Error(input.type)
    const { request } = input
    requests.push(request)
    if (request.action === 'list') return { versions: request.entryIds ? [] : history }
    if (request.action === 'sources' && sources) return sources(request.commit)
    if (request.action === 'disk') return { files: [{ ...saved.files[0], blob: 'e'.repeat(40) }],
      missing: ['报名.xlsx'], unavailable: [] }
    if (request.action === 'course-diff') return { total: 1, changes: [{ object: '原表', change: '门槛', before: '65%', after: '70%' }] }
    if (request.action === 'read') return { bytes: new Uint8Array([request.commit === original.commit ? 65 : 75]), path: request.path }
    if (request.action === 'create') return saved
    if (request.action === 'archive') return { bytes: new Uint8Array([80, 75, request.paths ? 1 : 2]),
      suggestedName: request.paths ? '所选工作文件.zip' : '试讲稿.zip' }
    if (request.action === 'restore') {
      const directory = request.paths ? '单份副本' : '整组副本'
      entries.push(entry(directory, 'directory'))
      return { directory, entryId: directory, paths: ['春游.glx'], errors: request.paths ? [] : ['报名.xlsx · 文件被占用'] }
    }
    throw new Error('Unexpected read')
  }) as WorkspaceFilesAPI
  render(<WorkspaceFilesTree files={files} directory="/work" onDirectory={vi.fn()} onFile={vi.fn()} />)
  await screen.findByText('春游.glx')
  return requests
}

it('keeps a multi-selection through the menu and extracts one file or a whole named version into a new folder', async () => {
  const requests = await mount()
  fireEvent.click(button('春游.glx'))
  fireEvent.click(button('报名.xlsx'), { ctrlKey: true })
  fireEvent.contextMenu(button('春游.glx'))
  expect(screen.queryByRole('menuitem', { name: '文件关联' })).toBeNull()
  fireEvent.click(screen.getByRole('menuitem', { name: '本地版本' }))
  await screen.findByText(/当前路径下没有版本记录/)
  const entryIds = ['春游.glx', '报名.xlsx']
  expect(requests).toEqual([{ action: 'list', entryIds }])
  expect(button('保存本地版本')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('版本名称'), { target: { value: ' 家长版 ' } })
  fireEvent.click(button('保存本地版本'))
  await screen.findByText('已在本机保存「家长版」')
  expect(requests.at(-1)).toEqual({ action: 'create', name: '家长版', entryIds })
  const manifest = within(screen.getByRole('region', { name: '版本文件清单' }))
  expect(manifest.getByText('报名.xlsx')).toBeVisible()
  fireEvent.click(button('取出副本 春游.glx'))
  await screen.findByText(/单份副本/)
  expect(requests.at(-1)).toEqual({ action: 'restore', commit: 'a'.repeat(40), paths: ['春游.glx'] })
  fireEvent.click(button('全部取出为副本'))
  expect(await screen.findByRole('alert')).toHaveTextContent('报名.xlsx · 文件被占用')
  expect(requests.at(-1)).toEqual({ action: 'restore', commit: 'a'.repeat(40) })
  fireEvent.click(button('在文件树定位'))
  expect(await screen.findByRole('button', { name: '整组副本', pressed: true })).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('allows workspace history without a selection and offers file links for a single Office source', async () => {
  const requests = await mount()
  fireEvent.click(button('本地版本'))
  await screen.findByText('家长版')
  expect(requests).toEqual([{ action: 'list' }])
  expect(screen.queryByLabelText('版本名称')).toBeNull()
  fireEvent.click(button('关闭本地版本'))
  fireEvent.contextMenu(button('报名.xlsx'))
  expect(screen.getByRole('menuitem', { name: '文件关联' })).toBeVisible()
})

it('asks for the selected GLX and its linked workbook only when opted in', async () => {
  const requests = await mount()
  fireEvent.click(button('春游.glx'))
  fireEvent.click(button('本地版本'))
  await screen.findByText(/当前路径下没有版本记录/)
  const sources = screen.getByRole('checkbox', { name: /一并保存关联来源/ })
  expect(sources).not.toBeChecked()
  fireEvent.click(sources)
  fireEvent.change(screen.getByLabelText('版本名称'), { target: { value: '家长版' } })
  fireEvent.click(button('保存本地版本'))
  await screen.findByText('已在本机保存「家长版」')
  expect(requests.at(-1)).toEqual({ action: 'create', entryIds: ['春游.glx'], name: '家长版', includeSources: true })
  const manifest = within(screen.getByRole('region', { name: '版本文件清单' }))
  expect(manifest.getByText('报名.xlsx')).toBeVisible()
})

it('restores a group of selected paths and clears it when switching versions', async () => {
  const requests = await mount(true)
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByLabelText('选择取出 春游.glx'))
  fireEvent.click(screen.getByLabelText('选择取出 报名.xlsx'))
  fireEvent.click(button('取出所选 2 份副本'))
  await screen.findByText(/单份副本/)
  expect(requests.at(-1)).toEqual({ action: 'restore', commit: 'a'.repeat(40), paths: ['春游.glx', '报名.xlsx'] })
  fireEvent.click(screen.getByText('试讲稿'))
  expect(screen.getByLabelText('选择取出 报名.xlsx')).not.toBeChecked()
  expect(button('全部取出为副本')).toBeVisible()
})

it('saves an entire selected history entry or just its checked paths without restoring or reading disk files', async () => {
  const exportBinary = vi.fn().mockResolvedValueOnce({ path: 'D:/交付/试讲稿.zip' }).mockResolvedValueOnce({ path: 'D:/交付/原表.zip' })
  vi.stubGlobal('desktopAPI', { exportBinary })
  const requests = await mount(true)
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByText('试讲稿'))
  expect(screen.getByText(/ZIP 仅含本版全部 2 个文件/)).toHaveTextContent('保留相对目录，不含 Git 历史')
  fireEvent.click(button('另存整版 ZIP'))
  expect(await screen.findByText(/D:\/交付\/试讲稿.zip/)).toHaveTextContent('将解压目录作为工作空间打开')
  expect(exportBinary).toHaveBeenNthCalledWith(1, { extension: 'zip', suggestedName: '试讲稿.zip', bytes: new Uint8Array([80, 75, 2]) })
  fireEvent.click(screen.getByLabelText('选择取出 报名.xlsx'))
  expect(screen.queryByRole('button', { name: '另存整版 ZIP' })).toBeNull()
  expect(screen.getByText(/ZIP 仅含本版勾选的 1 个文件/)).toBeVisible()
  fireEvent.click(button('另存所选 ZIP'))
  expect(await screen.findByText(/D:\/交付\/原表.zip/)).toBeVisible()
  expect(exportBinary).toHaveBeenNthCalledWith(2, { extension: 'zip', suggestedName: '所选工作文件.zip', bytes: new Uint8Array([80, 75, 1]) })
  expect(button('取出所选 1 份副本')).toBeEnabled()
  const commit = 'c'.repeat(40)
  expect(requests).toEqual([{ action: 'list' }, { action: 'archive', commit }, { action: 'archive', commit, paths: ['报名.xlsx'] }])
})

it('leaves the selection and its source notice intact when the native ZIP dialog is cancelled', async () => {
  let cancel!: (value: null) => void
  const dialog = new Promise<null>(resolve => { cancel = resolve })
  const exportBinary = vi.fn(() => dialog)
  vi.stubGlobal('desktopAPI', { exportBinary })
  await mount(false, async () => ({ relations: [], skipped: ['春游.glx'] }))
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '选中关联来源' }))
  await screen.findByRole('alert')
  await act(async () => { fireEvent.click(button('另存所选 ZIP')) })
  expect(exportBinary).toHaveBeenCalledOnce()
  expect(button('另存所选 ZIP')).toBeDisabled()
  await act(async () => { cancel(null) })
  expect(button('另存所选 ZIP')).toBeEnabled()
  expect(screen.getByLabelText('选择取出 春游.glx')).toBeChecked()
  expect(screen.getByRole('alert')).toHaveTextContent('无法读取「春游.glx」')
  expect(screen.getByRole('status')).toHaveTextContent('已选中「春游.glx」')
})

it('shows the picker identity for different same-named source books at identical locations', async () => {
  const link = { destination: '展示.glx', source: '原始资料.glx', locallyEdited: false, mode: 'live' as const,
    locations: ['费用.xlsx · 汇总!A1:A1 · 来源工作簿「费用.xlsx」'] }
  const book = (assetId: string) => ({ projectId: 'lesson', name: '费用.xlsx', assetId })
  await mount(false, async () => ({ skipped: [], relations: [
    { ...link, embedded: book('list'), state: 'same' },
    { ...link, embedded: book('fee'), state: 'different' },
    { ...link, source: '另一个.glx', embedded: book('other'), state: 'missing' },
  ] }))
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '核对版本内来源' }))
  const changed = (await screen.findByText('来源版本不同')).closest('article')
  expect(changed).toHaveTextContent('来源工作簿 ID fee')
  expect(screen.getByText('来源版本一致').closest('article')).toHaveTextContent('来源工作簿 ID list')
  expect(screen.getByText('本版缺少来源或依赖').closest('article')).not.toHaveTextContent('来源工作簿 ID')
})

it('reports adopted and archived sources independently of local edits and the selected copy paths', async () => {
  const link = { destination: '春游.glx', source: '报名.xlsx', locallyEdited: false, locations: ['第 1 页 · 报名表'] }
  const requests = await mount(true, async () => ({
    relations: [
      { ...link, mode: 'live', state: 'different' },
      { ...link, mode: 'manual', state: 'same', locallyEdited: true, locations: ['第 2 页 · 费用'] },
      { ...link, mode: 'pinned', state: 'pinned', commit: 'f'.repeat(40) },
      { ...link, mode: 'manual', state: 'missing', source: '活动/投票.html', missing: ['活动/vote.js'] },
      { ...link, mode: 'live', state: 'unknown', source: '通知.docx' },
    ],
    skipped: ['讲解.pptx'],
  }))
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByLabelText('选择取出 春游.glx'))
  expect(requests).toEqual([{ action: 'list' }])
  fireEvent.click(button('核对版本内来源'))
  const sources = within(screen.getByRole('region', { name: '版本内来源' }))
  const changed = (await sources.findByText('来源版本不同')).closest('article')
  expect(changed).toHaveTextContent('春游.glx 引用 报名.xlsx')
  expect(changed).toHaveTextContent('第 1 页 · 报名表')
  expect(sources.getByText('来源版本一致').closest('article')).toHaveTextContent('手动刷新 · 工程内另有手动修改')
  expect(sources.getByText('固定版本 ffffffff')).toBeVisible()
  expect(sources.getByText('本版缺少来源或依赖').closest('article')).toHaveTextContent('未收录 活动/vote.js')
  expect(sources.getByText('无法判断来源版本').closest('article')).toHaveTextContent('通知.docx')
  expect(sources.getByRole('alert')).toHaveTextContent('讲解.pptx')
  fireEvent.click(button('核对版本内来源'))
  fireEvent.click(button('核对版本内来源'))
  fireEvent.click(button('取出所选 1 份副本'))
  await screen.findByText(/单份副本/)
  const commit = 'a'.repeat(40)
  expect(requests.slice(1)).toEqual([{ action: 'sources', commit }, { action: 'restore', commit, paths: ['春游.glx'] }])
})

it('lets users change versions while checking and ignores late results from the previous one', async () => {
  let finish!: (value: WorkspaceVersionSources) => void
  const first = new Promise<WorkspaceVersionSources>(resolve => { finish = resolve })
  const requests = await mount(true, async commit => commit.startsWith('a') ? first : { relations: [], skipped: [] })
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '核对版本内来源' }))
  expect(screen.getByText('正在核对本版来源…')).toBeVisible()
  fireEvent.click(screen.getByText('试讲稿'))
  expect(button('核对版本内来源')).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(button('核对版本内来源'))
  await screen.findByText('本版未发现关联来源。')
  await act(async () => { finish({ relations: [], skipped: ['旧文件.glx'] }) })
  expect(screen.queryByText(/旧文件/)).toBeNull()
  expect(requests.slice(1)).toEqual(['a', 'c'].map(key => ({ action: 'sources', commit: key.repeat(40) })))
})

it('picks just the historical HTML and matching program resources, and reports a missing dependency without a disk fallback', async () => {
  const commit = 'f'.repeat(40)
  // Windows resolves a case variant to its recorded spelling. A case-sensitive
  // workspace can contain both files, and only the referenced one belongs here.
  const script = process.platform === 'win32' ? '活动/程序.JS' : '活动/程序.js'
  const manifest = ['活动/入口.html', '活动/地图.svg', script, '春游.glx']
  if (process.platform !== 'win32') manifest.push('活动/程序.JS')
  const calls: unknown[] = []
  let missing = false
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'workspace-links' && input.request.action === 'program') {
      calls.push(input.request)
      return { paths: missing ? ['活动/缺失.css'] : ['活动/地图.svg', '活动/程序.js'], notices: [], version: 'saved' }
    }
    if (input.type !== 'workspace-versions') throw new Error(input.type)
    const { request } = input
    if (request.action === 'list') return { versions: [{ name: '草稿', commit, createdAt: new Date().toISOString(),
      files: manifest.map(path => ({ path, bytes: 9, blob: 'a'.repeat(40) })) }] }
    if (request.action === 'restore') {
      calls.push(request)
      return { directory: '历史文件', entryId: 'copy', paths: request.paths, errors: [] }
    }
    throw new Error('Unexpected action')
  }) as WorkspaceFilesAPI
  render(<WorkspaceVersionsDialog workspaceId="space" files={files} targets={[]} onClose={vi.fn()} onReveal={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: '选中网页及资源' }))
  fireEvent.click(await screen.findByRole('button', { name: '取出所选 3 份副本' }))
  expect(await screen.findByText(/已取出 3 个文件/)).toBeVisible()
  expect(calls).toEqual([{ action: 'program', path: manifest[0], commit },
    { action: 'restore', commit, paths: manifest.slice(0, 3) }])
  fireEvent.click(button('取消选择'))
  missing = true
  fireEvent.click(button('选中网页及资源'))
  expect(await screen.findByRole('alert')).toHaveTextContent('活动/缺失.css')
  expect(screen.getByLabelText('选择取出 春游.glx')).not.toBeChecked()
})

it('merges only reachable historical sources and recoverable page resources, then waits for explicit extraction', async () => {
  const commit = '4'.repeat(40)
  const workbook = process.platform === 'win32' ? '数据/原表.XLSX' : '数据/原表.xlsx'
  const wanted = ['备注.txt', '春游.glx', '宣讲.pptx', '报名.docx', workbook, '互动/入口.html', '互动/vote.js', '互动/树.svg', '说明.docx', '年级组.glx']
  const others = ['固定.html', '无关.pptx', '另一份.xlsx']
  if (process.platform !== 'win32') others.push('数据/原表.XLSX')
  const reference = (destination: string, source: string, changes?: Partial<WorkspaceVersionRelation>): WorkspaceVersionRelation =>
    ({ destination, source, mode: 'live', state: 'same', locallyEdited: false, locations: [], ...changes })
  const calls: unknown[] = []
  const files = (async (input: WorkspaceFilesRequest) => {
    if (input.type === 'workspace-links' && input.request.action === 'program') {
      calls.push(input.request)
      return { paths: ['互动/vote.js', '互动/树.svg', '互动/缺失.css'], notices: [], version: '', unavailable: '网页依赖未齐' }
    }
    if (input.type !== 'workspace-versions') throw new Error(input.type)
    const { request } = input
    if (request.action === 'list') return { versions: [{ name: '发布版', commit, createdAt: new Date().toISOString(),
      files: [...wanted, ...others].map(path => ({ path, bytes: 12, blob: 'e'.repeat(40) })) }] }
    calls.push(request)
    if (request.action === 'sources') return { skipped: ['说明.docx', '无关.pptx'], relations: [
      reference('报名.docx', '数据/原表.xlsx', { mode: 'manual', state: 'different' }),
      reference('报名.docx', '年级组.glx', { embedded: { projectId: 'grade', assetId: 'book', name: '报名.xlsx' } }),
      reference('年级组.glx', '另一份.xlsx'),
      reference('宣讲.pptx', '报名.docx'),
      reference('春游.glx', '宣讲.pptx'),
      reference('春游.glx', '说明.docx'),
      reference('春游.glx', '互动/入口.html', { state: 'missing', missing: ['互动/缺失.css'] }),
      reference('春游.glx', '固定.html', { mode: 'pinned', state: 'pinned' }),
      reference('无关.pptx', '另一份.xlsx', { state: 'unknown' }),
    ] }
    if (request.action === 'restore') return { directory: '选取内容', entryId: 'copy', paths: request.paths, errors: [] }
    throw new Error('Unexpected action')
  }) as WorkspaceFilesAPI
  render(<WorkspaceVersionsDialog workspaceId="space" files={files} targets={[]} onClose={vi.fn()} onReveal={vi.fn()} />)
  fireEvent.click(await screen.findByLabelText('选择取出 备注.txt'))
  for (const path of ['春游.glx', '宣讲.pptx', '报名.docx']) expect(screen.getByTitle(path)).toHaveTextContent('选中关联来源')
  fireEvent.click(screen.getByTitle('春游.glx'))
  const warning = await screen.findByRole('alert')
  expect(warning).toHaveTextContent('「报名.docx」采用的「数据/原表.xlsx」与本版收录的原件不同')
  expect(warning).toHaveTextContent('互动/缺失.css')
  expect(warning).toHaveTextContent('无法读取「说明.docx」')
  expect(warning).not.toHaveTextContent('无关.pptx')
  for (const path of wanted) expect(screen.getByLabelText('选择取出 ' + path)).toBeChecked()
  for (const path of others) expect(screen.getByLabelText('选择取出 ' + path)).not.toBeChecked()
  expect(calls).toEqual([{ action: 'sources', commit }, { action: 'program', commit, path: '互动/入口.html' }])
  fireEvent.click(button('取出所选 10 份副本'))
  await screen.findByText(/已取出 10 个文件/)
  expect(calls.at(-1)).toEqual({ action: 'restore', commit, paths: expect.arrayContaining(wanted) })
})

it('still selects the document when its version cannot report links, and clears warnings on cancel', async () => {
  const calls = await mount(false, async () => { throw new Error('关联信息损坏') })
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '选中关联来源' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('关联信息损坏')
  expect(screen.getByLabelText('选择取出 春游.glx')).toBeChecked()
  expect(screen.getByLabelText('选择取出 报名.xlsx')).not.toBeChecked()
  expect(button('取出所选 1 份副本')).toBeEnabled()
  fireEvent.click(button('取消选择'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(calls.map(item => item.action)).toEqual(['list', 'sources'])
})

it('uses a single selected version as the disk baseline and refreshes the list without writing history', async () => {
  const requests = await mount()
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '对比磁盘稿' }))
  const compare = within(screen.getByRole('region', { name: '版本差异' }))
  expect((await compare.findByText('磁盘缺失')).parentElement).toHaveTextContent('报名.xlsx')
  expect(compare.getByText('内容变化').parentElement).toHaveTextContent('春游.glx')
  fireEvent.click(button('查看工程变化'))
  expect(await compare.findByText('70%')).toBeVisible()
  expect(requests.at(-1)).toEqual({ action: 'course-diff', before: 'a'.repeat(40), after: { diskBlob: 'e'.repeat(40) }, path: '春游.glx' })
  fireEvent.click(button('刷新对比'))
  expect(await compare.findByText('磁盘缺失')).toBeVisible()
  expect(compare.queryByText('70%')).toBeNull()
  expect(requests.map(item => item.action)).toEqual(['list', 'disk', 'course-diff', 'disk'])
  fireEvent(screen.getByRole('dialog', { name: '本地版本' }), new Event('cancel', { cancelable: true }))
  expect(button('对比磁盘稿')).toHaveFocus()
})

it('compares only saved manifests until the user requests the changed workbook, then resets details on version change', async () => {
  const requests = await mount(true)
  vi.stubGlobal('desktopAPI', { embeddedWorkbook: async ({ bytes }: { bytes: Uint8Array }) => ({
    snapshot: { inspection: { sheets: [{ name: '原表', cells: [{ cell: 'F1', value: bytes[0] }] }] } },
  }) })
  fireEvent.click(button('本地版本'))
  fireEvent.click(await screen.findByRole('button', { name: '对比版本' }))
  const compare = within(screen.getByRole('region', { name: '版本差异' }))
  const baseline = compare.getByRole('combobox', { name: '比较基准' }) as HTMLSelectElement
  expect(baseline).toHaveFocus()
  expect(baseline.title).toBe(baseline.selectedOptions[0].text)
  expect(baseline.title).toMatch(/^试讲稿 · /)
  expect(compare.getByText('内容变化').parentElement).toHaveTextContent('报名.xlsx')
  expect(compare.getByText('仅基准版有').parentElement).toHaveTextContent('说明.docx')
  expect(compare.getByText('仅所选版有').parentElement).toHaveTextContent('春游.glx')
  expect(requests).toEqual([{ action: 'list' }])
  fireEvent.click(button('查看单元格变化'))
  expect(await compare.findByText('原表!F1')).toBeVisible()
  expect(compare.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['65', '75'])
  expect(requests.slice(1)).toEqual(['c', 'a'].map(key => ({ action: 'read', commit: key.repeat(40), path: '报名.xlsx' })))
  fireEvent.change(compare.getByLabelText('比较基准'), { target: { value: 'd'.repeat(40) } })
  expect(baseline.title).toBe(baseline.selectedOptions[0].text)
  expect(baseline.title).toMatch(/^第一版 · /)
  expect(compare.getByText('0 个文件有差异 · 2 个相同')).toBeVisible()
  expect(compare.queryByText('原表!F1')).toBeNull()
  fireEvent.click(button('返回版本列表'))
  expect(button('对比版本')).toHaveFocus()
  expect(screen.getByRole('region', { name: '版本文件清单' })).toBeVisible()
  expect(requests).toHaveLength(3)
})
