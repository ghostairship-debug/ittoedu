// @vitest-environment node
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { exportGlxOriginal } from '../../src/main/workbench/glx/GlxDelivery'
import { importGlxOriginal } from '../../src/main/workbench/glx/GlxInsert'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { WorkspaceFiles } from '../../src/main/workbench/WorkspaceFiles'
import { operateWorkspaceVersions } from '../../src/main/workbench/workspaceVersions'
import { readWorkspaceProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { readWorkspaceProgramSource } from '../../src/main/workbench/workspaceLinks'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

async function scene(home: string, sources: Record<string, string>) {
  const root = join(home, '方案'), store = join(home, '历史')
  const put = async (name: string, source: string) => {
    const file = join(root, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, source)
  }
  await Promise.all(Object.entries(sources).map(([file, body]) => put(file, body)))
  const files = new WorkspaceFiles()
  const { workspaceId, rootEntryId } = await files.registerRoot(root)
  async function entryId(name: string) {
    let id = rootEntryId
    for (const part of name.split('/')) {
      const item = (await files.listChildren({ workspaceId, directoryEntryId: id })).entries.find(entry => entry.name === part)
      if (item?.status !== 'accessible') throw new Error('Missing fixture ' + name)
      id = item.entryId
    }
    return id
  }
  const capture = (name: string, commit?: string) => readWorkspaceProgramFiles(files, workspaceId, name, commit, store)
  const save = async (names: string[]) => operateWorkspaceVersions(files, { type: 'workspace-versions', workspaceId,
    request: { action: 'create', name: '试用稿', entryIds: await Promise.all(names.map(entryId)) } }, store)
  const restore = (commit: string) => operateWorkspaceVersions(files, { type: 'workspace-versions', workspaceId,
    request: { action: 'restore', commit } }, store)
  return { root, files, workspaceId, put, capture, save, restore }
}

it('embeds an untitled HTML draft with its manual edit and extracts the original files without a disk source', async ({ onTestFinished }) => {
  const records = { title: { kind: 'text' as const, binding: { kind: 'dom' as const,
    path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0 }], baseline: '今天' }, overrides: { text: '本周' } } }
  const html = patchHtmlAuthoringRecords('<html><body><h1>今天</h1><img src="图.svg">' +
    '<script type="module" src="card/start.js"></script></body></html>', records)
  const script = 'document.querySelector("h1").onclick = () => document.body.classList.toggle("active")'
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle r="8"/></svg>'
  const root = await mkdtemp(join(tmpdir(), 'untitled-glx-'))
  const host = new DocumentHostService(join(root, 'draft')), cold = new DocumentHostService(join(root, 'reopened'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await closeTestDocuments(cold)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const { documentId, epoch } = await host.internalAPI.create({ kind: 'text', source: html, resources: {
    assets: { '图.svg': Buffer.from(image) }, components: { card: { 'start.js': Buffer.from(script) } },
  } }, '未命名.html')
  const project = await importGlxOriginal(host, { documentId, epoch }, async () => { throw new Error('No disk source') })
  const file = join(root, '转入.glx')
  await host.saveGlx(project.documentId, file)
  await closeTestDocuments(host)
  const snapshot = await cold.open(file)
  const { manifest: { entry }, files } = modelToProjectData(snapshot.model)
  expect(entry.endsWith('/未命名.html')).toBe(true)
  expect(files[entry]).toContain('<h1>本周</h1>')
  expect(files[entry]).not.toContain('cw-html-authoring')
  const live = cold.registry.get(snapshot.documentId)
  for (const [name, content] of [['未命名.html', '\uFEFF' + html], ['card/start.js', script], ['图.svg', image]]) {
    const path = entry.slice(0, entry.lastIndexOf('/') + 1) + name
    expect(files[path]).toBe(content)
    const output = join(root, name.replace('/', '-'))
    await exportGlxOriginal(live, snapshot, path, output)
    expect(await readFile(output, 'utf8')).toBe(content)
  }
})

it('embeds the open entry and its newly referenced draft script together without changing the saved version', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'program-open-copy-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const path = '轮值/index.html'
  const { files, workspaceId, root } = await scene(home, {
    [path]: '<h1>今天</h1><script src="today.js"></script>', '轮值/today.js': 'window.step = 1',
    '轮值/week.js': 'window.step = 4', '别班/week.js': 'window.step = 3',
  })
  const draft = '<h1>本周</h1><script src="week.js"></script>'
  const sources = new Map([[join(root, path), draft], [join(root, '轮值/week.js'), 'window.step = 2']])
  const readDraft = async (filename: string) => sources.get(filename)
  const request = { action: 'program' as const, path, includeOriginal: true as const }
  const copy = await readWorkspaceProgramSource(files, workspaceId, { ...request, includeDrafts: true }, undefined, readDraft)
  expect(copy.original?.files.map(file => [file.path, new TextDecoder().decode(file.bytes)]))
    .toEqual([['index.html', draft], ['week.js', 'window.step = 2']])
  const saved = await readWorkspaceProgramSource(files, workspaceId, request, undefined, readDraft)
  expect(new TextDecoder().decode(saved.original?.files[0].bytes)).toContain('今天')
  expect(saved.original?.files.map(file => file.path)).toEqual(['index.html', 'today.js'])
})

it('keeps an open nested script ahead of disk when importing the active HTML document', async ({ onTestFinished }) => {
  const root = await mkdtemp(join(tmpdir(), 'glx-script-draft-'))
  const host = new DocumentHostService(join(root, 'recovery'))
  onTestFinished(async () => {
    await closeTestDocuments(host)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const filename = join(root, '网页.html'), nested = join(root, 'lib', 'step.js')
  await mkdir(dirname(nested))
  await writeFile(filename, '<script type="module" src="./lib/step.js"></script>')
  await writeFile(nested, 'export const step = 1')
  const first = await host.open(filename), script = await host.open(nested)
  const draft = 'export const step = 3'
  expect(await host.internalAPI.dispatch({ documentId: script.documentId, epoch: script.epoch, baseRevision: script.revision,
    operationId: 'edit-step', actor: 'human', mutation: { type: 'command', command: { type: 'markdown.replace', source: draft } },
  })).toMatchObject({ status: 'applied' })
  const source = { documentId: first.documentId, epoch: first.epoch }
  const imported = await importGlxOriginal(host, source, async () => { throw new Error('Not a picker grant') })
  const project = modelToProjectData(imported.model)
  const key = project.manifest.entry.replace(/网页\.html$/, 'lib/step.js')
  expect(project.files[key]).toBe(draft)
  expect((await host.readOpenedSource(nested))?.dirty).toBe(true)
  expect(await readFile(nested, 'utf8')).toBe('export const step = 1')
  await expect(importGlxOriginal(host, { ...source, epoch: 'prior' }, async () => filename)).rejects.toThrow('重新打开')
})

it('captures Vite root JSON imports, unused source modules and lock files without unrelated root data', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'vite-reference-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const locks = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']
  const sources = {
    'app/index.html': '<script type="module" src="/src/main.ts"></script>',
    'app/package.json': '{"scripts":{"build":"vite build"}}',
    'app/src/main.ts': 'import data from "../workbook.json"; const count: number = data.count; // import "../notes.json"',
    'app/src/unused.ts': 'export const next = 2',
    'app/workbook.json': '{"count":1}',
    ...Object.fromEntries(locks.map(name => ['app/' + name, 'lock'])),
  }
  const { capture } = await scene(home, { ...sources, 'app/notes.json': '{}', 'workbook.json': '{"count":8}' })
  const result = await capture('app/index.html')
  expect(result.paths).toEqual(Object.keys(sources).filter(path => path !== 'app/index.html').sort())
  expect(new TextDecoder().decode(result.siblingFiles.get('workbook.json'))).toBe('{"count":1}')
})

it('resolves extensionless Vite data imports against the scripts present in the captured revision', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'vite-extensions-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const sources = {
    'app/index.html': '<script type="module" src="/src/main.ts"></script>',
    'app/package.json': '{"scripts":{"build":"vite build"}}',
    'app/src/main.ts': 'import schedule from "../workbook"; import rule from "../rule"; console.log(schedule, rule)',
    'app/workbook.json': '{"capacity":21}',
    'app/rule.ts': 'export default 2',
    'app/rule.json': '{"unrelated":true}',
  }
  const { capture, put, save } = await scene(home, sources)
  const revision = await save(Object.keys(sources))
  await put('app/workbook.js', 'export default {}')
  expect((await capture('app/index.html')).paths).not.toContain('app/workbook.json')
  const historical = await capture('app/index.html', revision.commit)
  expect(historical.paths).toEqual(['app/package.json', 'app/rule.ts', 'app/src/main.ts', 'app/workbook.json'])
})

it('follows local page, stylesheet, module and data references, and never patches a historical source from disk', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'html-reference-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const entry = '项目/index.html'
  const html = '<link rel="stylesheet" href="../公共/入口.css"><iframe src="view.html"></iframe>' +
    '<script type="module" src="js/main.js"></script><script>fetch("result.json")</script>'
  const sources = {
    [entry]: html,
    '公共/入口.css': '@import "./主题.css";',
    '公共/主题.css': 'body{ background:url("./插图%20一.svg") }',
    '公共/插图 一.svg': '<svg></svg>',
    '项目/view.html': '<p>内容</p>',
    '项目/js/main.js': 'import "./helper.js";throw new Error("must not execute");',
    '项目/js/helper.js': 'export const count=12',
    '项目/result.json': '{"total":24}',
  }
  const { root, put, capture, save } = await scene(home, { ...sources, '项目/未引用.txt': '独立文件' })
  const current = await capture(entry)
  expect(current.html).toBe(html)
  expect(current.paths).toEqual(Object.keys(sources).filter(item => item !== entry).sort())
  expect(new TextDecoder().decode(current.siblingFiles.get('../公共/主题.css'))).toBe(sources['公共/主题.css'])
  const complete = await save(Object.keys(sources))
  const partial = await save([entry, ...current.paths.filter(item => item !== '公共/主题.css')])
  await put('项目/未引用.txt', '不影响网页')
  expect((await capture(entry)).version).toBe(current.version)
  await put('项目/js/helper.js', 'export const count=24')
  expect((await capture(entry)).version).not.toBe(current.version)
  await expect(capture(entry, partial.commit)).rejects.toMatchObject({ paths: expect.arrayContaining(['公共/主题.css']) })
  await rename(join(root, '公共'), join(home, '移出工作空间'))
  await expect(capture(entry)).rejects.toMatchObject({ paths: expect.arrayContaining(['公共/入口.css']) })
  const historical = await capture(entry, complete.commit)
  expect(historical.version).toBe(current.version)
  expect(historical.paths).toEqual(current.paths)
  expect(new TextDecoder().decode(historical.siblingFiles.get('js/helper.js'))).toBe(sources['项目/js/helper.js'])
}, 30_000)

it('limits an explicit dynamic image folder and refuses links, escaped references and restored copies', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'html-reference-scope-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const html = '<script>const P="图/";target.innerHTML=`<img src="${P+file}">`;</script>'
  const { root, put, capture, save, restore } = await scene(home, {
    '展示.html': html, '图/a.svg': '<svg/>', '图/非图片.txt': '1', '图/nested/b.svg': '<svg/>',
  })
  expect((await capture('展示.html')).paths).toEqual(['图/a.svg'])
  const version = await save(['图/a.svg'])
  const copy = await restore(version.commit)
  await put('展示.html', '<img src="' + copy.directory + '/图/a.svg">')
  await expect(capture('展示.html')).rejects.toThrow('副本目录')
  await symlink(join(root, '图'), join(root, '链接'), 'junction')
  await put('展示.html', '<img src="链接/a.svg">')
  await expect(capture('展示.html')).rejects.toThrow('链接')
  await writeFile(join(home, '外部.svg'), '<svg/>')
  await put('展示.html', '<img src="../外部.svg">')
  await expect(capture('展示.html')).rejects.toMatchObject({ paths: [] })
  await put('展示.html', '<img src="https://example.org/photo.jpg"><script>document.querySelector("p").style.backgroundImage=location.hash;</script>')
  const unresolved = await capture('展示.html')
  expect(unresolved.notices?.join(' ')).toContain('离线')
  expect(unresolved.notices?.join(' ')).toContain('静态依赖分析未覆盖')
  expect(unresolved.paths).toEqual([])
  await expect(capture('移走的页面.html')).rejects.toMatchObject({ message: expect.stringContaining('移走的页面.html'), paths: [] })
}, 20_000)
