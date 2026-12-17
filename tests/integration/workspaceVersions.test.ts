// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { unzipSync } from 'fflate'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { WEB_DEFINITION } from '../../src/components/web/data'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { localProgramVersion } from '../../src/core/course/embeddedProgram'
import { createCourseProjectV10Archive } from '../../src/core/drivers/codecs/courseProjectV10Archive'
import { readProgramDiskFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { createDocx } from '../../src/main/workbench/office/docxContent'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { newDesign } from '../../src/renderer/workbench/studio/designBoard'
import { applyOfficeFields, inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { operateWorkspaceVersions, restoredWorkspaceBoundary, restoredWorkspaceRoots } from '../../src/main/workbench/workspaceVersions'
import { workspaceVersionsRequestSchema, type WorkspaceVersionsRequest } from '../../src/shared/workbench/workspaceVersions'

async function open(directory: string, storage: string) {
  const files = new WorkspaceFiles()
  const { workspaceId, rootEntryId } = await files.registerRoot(directory)
  async function entry(name: string, directoryEntryId = rootEntryId) {
    const { entries } = await files.listChildren({ workspaceId, directoryEntryId })
    const file = entries.find(item => item.name === name)
    if (file?.status !== 'accessible') throw new Error('Missing fixture: ' + name)
    return file.entryId
  }
  const run = <T extends WorkspaceVersionsRequest['request']>(request: T) => {
    const input = { type: 'workspace-versions' as const, workspaceId, request }
    workspaceVersionsRequestSchema.parse(input)
    return operateWorkspaceVersions(files, input, storage)
  }
  return { entry, run, root: files.registeredRoot(workspaceId) }
}

it('retains explicit selections in a local Git history and restores single or grouped copies across restarts', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-versions-'))
  try {
    const directory = path.join(base, '工作空间'), storage = path.join(base, 'versions')
    const folder = path.join(directory, '原始 表格'), sheet = '报名 [测试].xlsx', filename = '原始 表格/' + sheet
    await fs.mkdir(folder, { recursive: true })
    const binary = Buffer.from([0x50, 0x4b, 0, 0xff, 0x0d, 0x0a])
    const oldReport = '第一行\r\n第二行\r\n'
    await Promise.all([
      fs.writeFile(path.join(folder, sheet), binary),
      fs.writeFile(path.join(directory, '报告.md'), oldReport),
      fs.writeFile(path.join(directory, '不相关.txt'), 'excluded'),
    ])
    const projectGit = (...args: string[]) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true })
    projectGit('init', '--quiet', '--template=')
    projectGit('add', '不相关.txt')
    const staged = projectGit('ls-files', '--stage')
    const first = await open(directory, storage)
    expect(await restoredWorkspaceBoundary(first.root, folder, storage)).toBeUndefined()
    await expect(fs.stat(storage)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await first.run({ action: 'list' })).versions).toEqual([])
    const table = await first.entry(sheet, await first.entry('原始 表格')), report = await first.entry('报告.md')
    const v1 = await first.run({ action: 'create', name: '方案一 70%', entryIds: [table, report] })
    expect(v1.files.map(file => file.path)).toEqual([filename, '报告.md'])
    await fs.writeFile(path.join(directory, '报告.md'), '第二版')
    const v2 = await first.run({ action: 'create', name: '方案二', entryIds: [report] })
    expect(v1.commit).not.toEqual(v2.commit)
    const reopened = await open(directory, storage)
    expect((await reopened.run({ action: 'list' })).versions).toEqual([v2, v1])
    const tableAgain = await reopened.entry(sheet, await reopened.entry('原始 表格'))
    expect((await reopened.run({ action: 'list', entryIds: [tableAgain] })).versions).toEqual([v1])
    await fs.unlink(path.join(folder, sheet))
    const stored = await reopened.run({ action: 'read', commit: v1.commit, path: filename })
    expect(Buffer.from(stored.bytes)).toEqual(binary)
    const whole = await reopened.run({ action: 'archive', commit: v1.commit })
    const extracted = unzipSync(whole.bytes)
    expect(Object.keys(extracted)).toEqual([filename, '报告.md'])
    expect(Buffer.from(extracted[filename])).toEqual(binary)
    expect(Buffer.from(extracted['报告.md']).toString()).toBe(oldReport)
    const selected = await reopened.run({ action: 'archive', commit: v1.commit, paths: [filename] })
    expect(Object.keys(unzipSync(selected.bytes))).toEqual([filename])
    await expect(reopened.run({ action: 'archive', commit: v2.commit, paths: [filename] })).rejects.toThrow('未包含')
    const batch = await reopened.run({ action: 'restore', commit: v1.commit })
    expect(batch.errors).toEqual([])
    expect(batch.paths).toEqual([filename, '报告.md'])
    expect(await fs.readFile(path.join(directory, batch.directory, filename))).toEqual(binary)
    expect(await fs.readFile(path.join(directory, batch.directory, '报告.md'), 'utf8')).toBe(oldReport)
    const single = await reopened.run({ action: 'restore', commit: v1.commit, paths: ['报告.md'] })
    expect(await fs.readdir(path.join(directory, single.directory))).toEqual(['报告.md'])
    expect(await fs.readFile(path.join(directory, '报告.md'), 'utf8')).toBe('第二版')
    expect(projectGit('ls-files', '--stage')).toBe(staged)
    expect(projectGit('rev-list', '--all')).toBe('')
    await expect(reopened.run({ action: 'read', commit: v2.commit, path: filename })).rejects.toThrow('未包含')
    const other = await open(folder, storage)
    await expect(other.run({ action: 'read', commit: v1.commit, path: filename })).rejects.toThrow('未找到')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)

it('optionally saves the selected GLX and Word sources once, skips pinned copies and reports missing workbooks', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-linked-versions-'))
  try {
    const directory = path.join(base, 'workspace')
    await fs.mkdir(path.join(directory, '原表'), { recursive: true })
    const project = createBlankCourseProjectV10()
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    const workbook = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '汇总', rows: [[n]] }] })
    const [original, newer, docx] = await Promise.all([workbook(41), workbook(45),
      createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '41' }] })])
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
    const assets: Record<string, Uint8Array> = {}
    for (const mode of ['live', 'manual', 'pinned'] as const) {
      const filename = mode === 'pinned' ? '不需要磁盘原件.xlsx' : '原表/报名.xlsx'
      assets[mode] = original
      project.assets[mode] = { id: mode, path: 'workbooks/' + mode + '.xlsx', workbookVersion: digest(original),
        workspaceLink: { path: filename, version: digest(mode === 'manual' ? newer : original), mode } }
      project.instances[mode] = { id: mode, definitionId: WEB_DEFINITION.id, data: { html: '<table></table>' },
        authoring: { workbook: { assetId: mode, sheet: '汇总', range: 'A1:A1' } } }
    }
    const linked = applyOfficeFields(docx, { type: 'bind', paragraphId: inspectOfficeFields(docx).paragraphs[0].id,
      start: 0, text: '41', value: '41', source: { path: '费用.xlsx', mode: 'manual', sheet: '汇总', cell: 'A1' } })
    project.assets.notice = { id: 'notice', path: 'office/notice.docx', officeVersion: digest(linked.bytes),
      workspaceLink: { path: '报告.docx', version: digest(linked.bytes), mode: 'live' } }
    project.instances.notice = { id: 'notice', definitionId: WEB_DEFINITION.id, data: { html: '<p>41</p>' },
      authoring: { officeView: { assetId: 'notice', format: 'docx' } } }
    assets.notice = linked.bytes
    project.instances[project.rootIds[0]].childIds = Object.keys(assets)
    const glx = createCourseProjectV10Archive({ project, resources: { assets, components: {} } })
    await Promise.all([fs.writeFile(path.join(directory, '展示.glx'), glx), fs.writeFile(path.join(directory, '报告.docx'), linked.bytes),
      fs.writeFile(path.join(directory, '原表/报名.xlsx'), newer), fs.writeFile(path.join(directory, '费用.xlsx'), original)])
    const storage = path.join(base, 'storage')
    const { entry, run } = await open(directory, storage)
    const entryIds = await Promise.all([entry('展示.glx'), entry('报告.docx')])
    const create = { action: 'create' as const, name: '与来源一起', entryIds: [entryIds[0]], includeSources: true }
    const version = await run(create)
    expect(version.files.map(file => file.path)).toEqual(['展示.glx', '原表/报名.xlsx', '报告.docx', '费用.xlsx'])
    expect(await run({ action: 'text', commit: version.commit, path: '报告.docx' })).toMatchObject([{ text: '41' }])
    expect((await run({ action: 'read', commit: version.commit, path: '原表/报名.xlsx' })).bytes).toEqual(Buffer.from(newer))
    const copy = await run({ action: 'restore', commit: version.commit })
    const moved = path.join(directory, '存档')
    await fs.rename(path.join(directory, copy.directory), moved)
    await fs.mkdir(path.join(directory, copy.directory))
    const reopened = await open(directory, storage)
    const isRestored = await restoredWorkspaceRoots(reopened.root, storage)
    expect(await isRestored(moved)).toBe(true)
    expect(await isRestored(path.join(directory, copy.directory))).toBe(false)
    expect(await restoredWorkspaceBoundary(reopened.root, path.join(moved, '原表', '报名.xlsx'), storage)).toBe(moved)
    const fromCopy = await reopened.entry('展示.glx', await reopened.entry('存档'))
    await expect(reopened.run({ ...create, entryIds: [fromCopy] })).rejects.toThrow(/存档.*独立工作空间/)
    const independent = await open(moved, storage)
    expect(await restoredWorkspaceBoundary(independent.root, path.join(moved, '展示.glx'), storage)).toBeUndefined()
    await fs.unlink(path.join(directory, '原表/报名.xlsx'))
    await expect(run(create)).rejects.toThrow(/原表\/报名.xlsx.*只存所选文件/)
    const only = await run({ action: 'create', name: '只留工程', entryIds })
    expect(only.files.map(file => file.path)).toEqual(['展示.glx', '报告.docx'])
    // The deleted workbook is available in the first commit. The fee sheet
    // present on disk cannot fill a gap in the second commit.
    expect(await run({ action: 'sources', commit: version.commit })).toMatchObject({ skipped: [], relations: [
      { destination: '展示.glx', source: '原表/报名.xlsx', mode: 'live', state: 'different', locallyEdited: false },
      { source: '原表/报名.xlsx', mode: 'manual', state: 'same', locallyEdited: true },
      { source: '不需要磁盘原件.xlsx', state: 'pinned' },
      { source: '报告.docx', state: 'same', locallyEdited: false },
      { destination: '报告.docx', source: '费用.xlsx', state: 'unknown' },
    ] })
    expect((await run({ action: 'sources', commit: only.commit })).relations).toContainEqual(expect.objectContaining({
      destination: '报告.docx', source: '费用.xlsx', state: 'missing', missing: ['费用.xlsx'],
    }))
    expect((await run({ action: 'list' })).versions).toHaveLength(2)
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)

it('captures only real HTML dependencies for selected pages and GLX links, without following a downloaded document into private sources', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-page-versions-'))
  try {
    const directory = path.join(base, '工作区'), web = path.join(directory, '网页')
    await fs.mkdir(web, { recursive: true })
    const project = createBlankCourseProjectV10()
    project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
    for (const mode of ['live', 'pinned'] as const) {
      const link = { path: mode === 'live' ? '网页/index.html' : '已固定.html', mode, version: 'old', adopted: 'old', paths: ['旧稿遗留.xlsx'] }
      project.instances[mode] = { id: mode, definitionId: WEB_DEFINITION.id, data: { html: '<div>保留的内嵌稿</div>' },
        authoring: { programLink: link } }
    }
    project.instances[project.rootIds[0]].childIds = ['live', 'pinned']
    const doc = await createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '41' }] })
    const linked = applyOfficeFields(doc, { type: 'bind', paragraphId: inspectOfficeFields(doc).paragraphs[0].id,
      start: 0, text: '41', value: '41', source: { path: '私有来源.xlsx', mode: 'live', sheet: '汇总', cell: 'A1' } })
    const html = '<!doctype html><link rel="stylesheet" href="./theme.css"><link rel="preload" as="fetch" href="./附件.docx"><script type="module" src="./main.js"></script>'
    await Promise.all([
      fs.writeFile(path.join(directory, '私有来源.xlsx'), '不应沿着网页附件继续跟踪'),
      fs.writeFile(path.join(directory, '旧稿遗留.xlsx'), '以当前入口为准'),
      fs.writeFile(path.join(web, '附件.docx'), linked.bytes),
      fs.writeFile(path.join(web, 'index.html'), html),
      fs.writeFile(path.join(web, '说明.htm'), html),
      fs.writeFile(path.join(web, 'theme.css'), 'body { background: url("./logo.svg"); }'),
      fs.writeFile(path.join(web, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      fs.writeFile(path.join(web, '未采用.svg'), '<svg></svg>'),
      fs.writeFile(path.join(web, 'main.js'), 'import "./label.js"; fetch("./附件.docx").then(r => r.arrayBuffer())'),
      fs.writeFile(path.join(web, 'label.js'), 'document.title = "春游"\r\n'),
    ])
    const storage = path.join(base, 'storage')
    const { entry, run, root } = await open(directory, storage)
    const program = project.instances.live.authoring!.programLink!
    program.version = (await readProgramDiskFiles(root, program.path, storage)).version
    program.adopted = localProgramVersion(project.instances.live, {})
    const glx = createCourseProjectV10Archive({ project, resources: { assets: {}, components: {} } })
    await fs.writeFile(path.join(directory, '春游.glx'), glx)
    const glxId = await entry('春游.glx'), htmId = await entry('说明.htm', await entry('网页'))
    const version = await run({ action: 'create', name: '连带来源', entryIds: [glxId, htmId], includeSources: true })
    const expected = ['春游.glx', '网页/index.html', '网页/说明.htm', '网页/main.js', '网页/theme.css', '网页/label.js', '网页/logo.svg', '网页/附件.docx']
    expect(version.files.map(file => file.path).sort()).toEqual(expected.sort())
    const only = await run({ action: 'create', name: '只存入口', entryIds: [htmId] })
    expect(only.files.map(file => file.path)).toEqual(['网页/说明.htm'])
    const partial = await run({ action: 'create', name: '未留依赖', entryIds: [glxId, await entry('index.html', await entry('网页'))] })
    const missing = await run({ action: 'sources', commit: partial.commit })
    expect(missing.relations[0]).toMatchObject({ state: 'missing', missing: expect.arrayContaining(['网页/main.js', '网页/theme.css']) })
    await fs.writeFile(path.join(web, 'label.js'), 'document.title = "秋游"')
    const changed = await run({ action: 'create', name: '只改了网页依赖', entryIds: [glxId], includeSources: true })
    expect((await run({ action: 'sources', commit: changed.commit })).relations[0]).toMatchObject({ state: 'different' })
    await fs.unlink(path.join(web, 'label.js'))
    expect((await run({ action: 'sources', commit: version.commit })).relations[0]).toMatchObject({
      source: '网页/index.html', state: 'same', locallyEdited: false,
    })
    await expect(run({ action: 'create', name: '缺少依赖', entryIds: [glxId], includeSources: true })).rejects.toThrow(/label.js.*只存所选文件/s)
    const copy = await run({ action: 'restore', commit: version.commit })
    expect(copy.errors).toEqual([])
    expect(await fs.readFile(path.join(directory, copy.directory, '网页/label.js'), 'utf8')).toBe('document.title = "春游"\r\n')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)

it('compares one committed selection to disk without taking another snapshot and rejects stale or unrelated details', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'guoling-disk-compare-'))
  try {
    const directory = path.join(base, '工作区'), storage = path.join(base, 'storage')
    await fs.mkdir(directory)
    const save = (file: string, data: string | Uint8Array) => fs.writeFile(path.join(directory, file), data)
    const project = createBlankCourseProjectV10('上一版标题')
    const glx = () => createCourseProjectV10Archive({ project, resources: { assets: {}, components: {} } })
    const board = newDesign()
    const design = () => JSON.stringify({ format: 'guoling.design', version: 1, board, assets: [] })
    const doc = (text: string) => createDocx({ format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text }] })
    const sheet = (n: number) => createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[n]] }] })
    const [notice, edited, book, currentBook] = await Promise.all([doc('周三'), doc('周四'), sheet(40), sheet(41)])
    const selected = ['首屏.html','通知.docx','报名.xlsx','介绍.glx','海报.design.json','保留.md','移走.txt','已换成目录.txt']
    await Promise.all([save('首屏.html', '<p>甲</p>'), save('通知.docx', notice), save('报名.xlsx', book), save('介绍.glx', glx()),
      save('海报.design.json', design()), save('保留.md', '# 昨天\r\n'), save('移走.txt', '已移走'), save('已换成目录.txt', '一份旧文档')])
    const { run, entry } = await open(directory, storage)
    const version = await run({ action: 'create', name: '唯一本地版本', entryIds: await Promise.all(selected.map(name => entry(name))) })
    const { commit } = version
    const repo = path.join(storage, (await fs.readdir(storage))[0])
    const objects = () => execFileSync('git', ['--git-dir=.', 'count-objects'], { cwd: repo, windowsHide: true, encoding: 'utf8' })
    const before = objects()
    project.title = '磁盘标题'
    board.name = '最新海报'
    await Promise.all([
      save('首屏.html', '<p>乙</p>'), save('通知.docx', edited), save('报名.xlsx', currentBook), save('介绍.glx', glx()),
      save('海报.design.json', design()), save('无关.html', '<p>乙</p>'), fs.unlink(path.join(directory, '移走.txt')),
      fs.unlink(path.join(directory, '已换成目录.txt')).then(() => fs.mkdir(path.join(directory, '已换成目录.txt'))),
    ])
    const disk = await run({ action: 'disk', commit })
    expect(disk.missing).toEqual(['移走.txt'])
    expect(disk.unavailable).toMatchObject([{ path: '已换成目录.txt' }])
    expect(disk.files.map(file => file.path)).toEqual(selected.slice(0, 6))
    const blob = (name: string) => disk.files.find(file => file.path === name)!.blob
    expect(blob('保留.md')).toBe(version.files.find(file => file.path === '保留.md')!.blob)
    expect(blob('首屏.html')).not.toBe(version.files.find(file => file.path === '首屏.html')!.blob)
    const course = (path: string) => run({ action: 'course-diff', path, before: commit, after: { diskBlob: blob(path) } })
    const text = () => run({ action: 'text', commit, path: '通知.docx', diskBlob: blob('通知.docx') })
    const source = () => run({ action: 'read', commit, path: '首屏.html', diskBlob: blob('首屏.html') })
    expect((await course('介绍.glx')).changes).toMatchObject([{ change: '标题', after: '磁盘标题' }])
    expect((await course('海报.design.json')).changes).toMatchObject([{ change: '画板名称', after: '最新海报' }])
    expect(await text()).toMatchObject([{ text: '周四' }])
    expect(Buffer.from((await source()).bytes).toString()).toBe('<p>乙</p>')
    expect((await run({ action: 'read', commit, path: '报名.xlsx', diskBlob: blob('报名.xlsx') })).bytes).toEqual(Buffer.from(currentBook))
    await expect(run({ action: 'read', commit, path: '无关.html', diskBlob: blob('首屏.html') })).rejects.toThrow('未包含')
    await Promise.all([save('首屏.html', '<p>丙</p>'), save('通知.docx', notice), fs.unlink(path.join(directory, '介绍.glx'))])
    await expect(source()).rejects.toThrow('刷新对比')
    await expect(text()).rejects.toThrow('刷新对比')
    await expect(course('介绍.glx')).rejects.toThrow('刷新对比')
    expect((await run({ action: 'list' })).versions).toEqual([version])
    expect(objects()).toBe(before)
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
}, 15_000)
