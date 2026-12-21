// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import {
  buildToc, canvasSchema, deckSchema, ProjectEditPrototype, projectEditInputSchema, projectEditJSONSchema,
  type ProjectData, type ProjectEditInput,
} from '../../../src/core/v2/projectEditPrototype'

// Load the author's ESM directly. programs.mjs embeds the runtime functions' own source.
const load = createRequire(import.meta.url)
type SceneObject = { key?: string, text?: string, x: number, y: number, width: number, height: number }
type Scene = {
  key: string, name: string, chapter: string, objects: SceneObject[],
  states?: { key: string, name: string }[], initial?: string,
}
const { canvas, projectTitle, scenes }: {
  canvas: { width: number, height: number }, projectTitle: string, scenes: Scene[],
} = load('../../../docs/creative-production/works/blue-descent/src/deck.mjs')
const { pressureHTML, movieHTML }: {
  pressureHTML: (sceneId: string) => string, movieHTML: (sceneId: string) => string,
} = load('../../../docs/creative-production/works/blue-descent/src/programs.mjs')

const pages = scenes.map(({ key, name, chapter }, i) => ({
  id: key, title: name, chapter, path: `pages/page-${String(i + 1).padStart(2, '0')}.html`, ...canvas,
}))
const manifest = {
  schemaVersion: 2, projectId: 'blue-descent', title: projectTitle, entry: pages[0].path, exportPolicy: 'html',
} as const
const pressurePath = 'modules/pressure.html'
const labPath = 'modules/pressure-lab.html'
const original = pressureHTML('pressure')
const changed = original.replace('静水压力随深度变化', '水压实验 · 修订版')
const [pressure, encounter, evidence] = [scenes[7], scenes[11], scenes[17]]
const bounds = ({ x, y, width, height }: SceneObject) => ({ x, y, w: width, h: height, z: 1 })
const labFrame = bounds(pressure.objects.find(o => o.key === 'pressure')!)
const movieFrame = bounds(encounter.objects.find(o => o.key === 'movie')!)
const caption = encounter.objects.find(o => o.text?.startsWith('Crossota'))!
const states = evidence.states!.map(({ key, name }) => ({
  id: key, pageId: evidence.key, name, initial: key === evidence.initial,
}))

function independentProject() {
  const files = Object.fromEntries(pages.map(({ path, title }, i) => [
    path, `<!doctype html><h1>${title}</h1>` + scenes[i].objects
      .filter(o => o.text && o !== caption).map(o => `<p>${o.text}</p>`).join(''),
  ]))
  files[pressurePath] = original
  files['modules/movie.html'] = movieHTML(encounter.key)
  files['modules/caption.html'] = `<p>${caption.text}</p>`
  return new ProjectEditPrototype({
    manifest, deck: { pages, toc: buildToc(pages) }, bindings: { links: [] }, files,
    canvas: {
      blocks: [
        { id: 'lab-8', pageId: pressure.key, path: pressurePath, frame: labFrame, shared: true },
        { id: 'movie', pageId: encounter.key, path: 'modules/movie.html', frame: movieFrame },
        { id: 'caption', pageId: encounter.key, path: 'modules/caption.html', frame: bounds(caption) },
      ],
      cameras: [], states,
    },
  })
}

type Operations = ProjectEditInput['operations']
const reorder: Operations = [{ op: 'page.move', pageId: 'pressure', index: 4 }]
const place: Operations = [{
  op: 'block.place', block: {
    id: 'lab-12', pageId: 'crossota', path: pressurePath, shared: true,
    frame: { x: -17, y: 114, w: 700, h: 480, z: 3 },
  },
}]
const adjust: Operations = [
  { op: 'block.resize', blockId: 'movie', w: 440, h: 310 },
  { op: 'block.move', blockId: 'lab-12', x: 550, y: 154 },
  { op: 'block.resize', blockId: 'lab-12', w: 540, h: 377 },
]
const focus = { id: 'focus', pageId: 'crossota', blockId: 'lab-12', name: '聚焦压力实验' }
const zoom: Operations = [{ op: 'camera.add', camera: focus }]

function runLab(project: ProjectEditPrototype, pageId: string, path: string) {
  const matches = project.pageLayout(pageId).blocks.filter(b => b.path === path && b.shared)
  expect(matches).toHaveLength(1)
  const dom = new JSDOM(project.blockSource(matches[0].id), {
    runScripts: 'dangerously',
    beforeParse(window) {
      // jsdom lacks the media query API used by the original bootstrap.
      Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: false }) })
    },
  })
  const { document } = dom.window
  return {
    title: document.title,
    click(depth: number) {
      document.querySelector<HTMLButtonElement>(`button[data-depth="${depth}"]`)!.click()
    },
    reading: () => ['depth', 'mpa', 'atm'].map(id => document.getElementById(id)!.textContent),
    close: () => dom.window.close(),
  }
}

function checkNavigation(project: ProjectEditPrototype) {
  const { deck } = project.snapshot()
  expect(deck.pages[4]).toEqual(pages[7])
  expect(deck.toc.flatMap(section => section.pageIds)).toEqual(deck.pages.map(p => p.id))
  expect(project.navigate('pressure')).toMatchObject({ id: 'pressure', title: '08 · 水的压力', path: 'pages/page-08.html' })
  expect(project.navigate('twilight', 'next')?.id).toBe('pressure')
  expect(project.navigate('pressure', 'prev')?.id).toBe('twilight')
  expect(project.navigate('pressure', 'next')?.id).toBe('colour')
  expect(project.navigate('colour', 'prev')?.id).toBe('pressure')
  expect(project.navigate('bioluminescence', 'next')?.id).toBe('adaptation')
}

describe('组一 · 深蓝之下，20 幕与独立原件', () => {
  it('稳定跳转、相对导航、允许叠放并精确提示、调布局、共享改源与独立运行、聚焦', () => {
    const project = independentProject()
    const before = project.snapshot()
    expect(before.deck.pages).toHaveLength(20)
    expect(before.deck.pages[4].id).toBe('colour')
    expect(project.navigate('twilight', 'next')?.id).toBe('colour')
    expect(project.navigate('pressure')).toEqual(before.deck.pages[7])
    project.edit({ operationId: 'move-page', expectedRevision: 0, operations: reorder })
    checkNavigation(project)
    expect(project.pageLayout('crossota')).toMatchObject({
      width: 1600, height: 900, blocks: [{ id: 'movie', frame: movieFrame }, { id: 'caption', frame: bounds(caption) }],
    })

    const receipt = project.edit({ operationId: 'share', expectedRevision: 1, operations: place })
    expect(receipt.revision).toBe(2)
    expect(receipt.overlaps).toEqual([{
      pageId: 'crossota', blockId: 'lab-12', otherBlockId: 'movie',
      rect: { x: 83, y: 154, w: 600, h: 440 }, area: 264000,
    }])
    expect(receipt.outOfBounds).toEqual([{
      pageId: 'crossota', blockId: 'lab-12', left: 17, top: 0, right: 0, bottom: 0,
    }])
    expect(project.pageLayout('crossota').blocks).toHaveLength(3)
    const [shrinkMovie, moveLab, shrinkLab] = adjust
    expect(project.edit({ operationId: 'shrink-movie', expectedRevision: 2, operations: [shrinkMovie] }).overlaps)
      .toMatchObject([{ blockId: 'movie', otherBlockId: 'lab-12', area: 440 * 310 }])
    expect(project.edit({ operationId: 'move-lab', expectedRevision: 3, operations: [moveLab] }).overlaps)
      .toMatchObject([{ blockId: 'lab-12', otherBlockId: 'caption', area: 131 * 91 }])
    expect(project.edit({ operationId: 'shrink-lab', expectedRevision: 4, operations: [shrinkLab] }))
      .toMatchObject({ overlaps: [], outOfBounds: [] })
    expect(project.pageLayout('pressure').blocks[0].frame).toEqual(labFrame)
    expect(project.pageLayout('crossota').blocks.find(b => b.id === 'lab-12')!.frame)
      .toEqual({ x: 550, y: 154, w: 540, h: 377, z: 3 })

    project.replaceSource(pressurePath, changed, 5)
    expect(project.blockSource('lab-8')).toBe(changed)
    expect(project.blockSource('lab-12')).toBe(changed)
    const a = runLab(project, 'pressure', pressurePath)
    const b = runLab(project, 'crossota', pressurePath)
    try {
      expect([a.title, b.title]).toEqual(['水压实验 · 修订版', '水压实验 · 修订版'])
      a.click(1000)
      b.click(0)
      b.click(4000)
      expect(a.reading()).toEqual(['1,000', '10.2', '100'])
      expect(b.reading()).toEqual(['4,000', '40.3', '398'])
    } finally {
      a.close()
      b.close()
    }
    project.edit({ operationId: 'zoom', expectedRevision: 6, operations: zoom })
    expect(project.snapshot().canvas.cameras).toEqual([focus])
  })

  it('后续目标不存在时全批回滚，重试只返回原回执，同编号换载荷拒绝', () => {
    const project = independentProject()
    const before = project.snapshot()
    expect(() => project.edit({ operationId: 'bad-batch', expectedRevision: 0, operations: [
      { op: 'page.update', pageId: 'pressure', patch: { title: '不应提交' } },
      ...place,
      { op: 'block.move', blockId: 'absent', x: 0, y: 0 },
    ] })).toThrow('not-found: absent')
    expect(project.revision).toBe(0)
    expect(project.undoDepth).toBe(0)
    expect(project.snapshot()).toStrictEqual(before)

    const request = { operationId: 'stable', expectedRevision: 0, operations: place }
    const receipt = project.edit(request)
    expect(project.edit(structuredClone(request))).toEqual(receipt)
    expect(() => project.edit({ ...request, operations: reorder })).toThrow('operation-payload-mismatch')
    expect(project.revision).toBe(1)
    expect(project.undoDepth).toBe(1)
    expect(project.undo()).toBe(true)
    expect(project.edit(request)).toEqual(receipt)
    expect(project.snapshot()).toStrictEqual(before)
    expect(project.revision).toBe(2)
  })

  it('同版不同目标可提交，同目标冲突，跨结构修改或撤销不能沿用旧版', () => {
    const project = independentProject()
    function rename(pageId: string, title: string, expectedRevision = 0) {
      return project.edit({ operationId: title, expectedRevision, operations: [
        { op: 'page.update', pageId, patch: { title } },
      ] })
    }
    rename('pressure', '水压')
    expect(() => rename('pressure', '过期改名')).toThrow('conflict')
    expect(rename('crossota', '一次相遇').revision).toBe(2)
    expect(project.navigate('pressure')?.title).toBe('水压')
    expect(project.navigate('crossota')?.title).toBe('一次相遇')
    project.edit({ operationId: 'move', expectedRevision: 2, operations: reorder })
    expect(() => rename('colour', '调序前', 2)).toThrow('conflict')
    project.undo()
    expect(() => rename('colour', '撤销前', 3)).toThrow('conflict')
    expect(project.revision).toBe(4)
  })

  it('新增页面不能复用独立副本的源码路径', () => {
    const project = independentProject()
    const copyPath = 'modules/private.html'
    project.edit({ operationId: 'private-copy', expectedRevision: 0, operations: [
      { op: 'block.duplicate', blockId: 'lab-8', newBlockId: 'private', copyPath },
    ] })
    const before = project.snapshot()
    expect(() => project.edit({ operationId: 'reuse-page', expectedRevision: 1, operations: [
      { op: 'page.add', page: { ...pages[7], id: 'alias', path: copyPath } },
    ] })).toThrow('private-source-reused')
    expect(project.snapshot()).toStrictEqual(before)
    expect(project.revision).toBe(1)
    expect(project.undoDepth).toBe(1)
  })

  it('工程入口不能复用独立副本的源码路径，即使所有页面均未引用它', () => {
    const data = independentProject().snapshot()
    data.canvas.blocks[0].shared = false
    expect(() => new ProjectEditPrototype({
      ...data, manifest: { ...data.manifest, entry: data.canvas.blocks[0].path },
    })).toThrow('private-source-reused')
  })

  it('文件清单、新建副本和私有源码引用均忽略路径大小写', () => {
    const data = independentProject().snapshot()
    const alias = pressurePath.toUpperCase()
    expect(() => new ProjectEditPrototype({
      ...data, files: { ...data.files, [alias]: changed },
    })).toThrow('source-exists')

    const [lab] = data.canvas.blocks
    lab.shared = false
    const project = new ProjectEditPrototype(data)
    expect(() => project.edit({ operationId: 'copy-alias', expectedRevision: 0, operations: [
      { op: 'block.duplicate', blockId: lab.id, newBlockId: 'copy', copyPath: alias },
    ] })).toThrow('source-exists')
    expect(() => project.edit({ operationId: 'page-alias', expectedRevision: 0, operations: [
      { op: 'page.add', page: { ...pages[7], id: 'alias', path: alias } },
    ] })).toThrow('private-source-reused')
    expect(() => project.edit({ operationId: 'block-alias', expectedRevision: 0, operations: [
      { op: 'block.place', block: { ...lab, id: 'alias', path: alias, shared: true } },
    ] })).toThrow('private-source-reused')
    expect(() => new ProjectEditPrototype({
      ...data, manifest: { ...manifest, entry: alias },
    })).toThrow('private-source-reused')
    // NTFS folds final/medial Greek sigma via upper-case comparison.
    expect(() => new ProjectEditPrototype({
      ...data, files: { ...data.files, 'modules/AΣ-1.html': original, 'modules/Aσ-1.html': changed },
    })).toThrow('source-exists')
    expect(project.snapshot()).toStrictEqual(data)
  })

  it('小数坐标贴住页面和相邻块的边缘时不误报越界或重叠', () => {
    const project = independentProject()
    const pageId = pressure.key
    expect(project.edit({ operationId: 'page-edge', expectedRevision: 0, operations: [
      { op: 'page.update', pageId, patch: { width: 300.7, height: 300.7 } },
      { op: 'block.move', blockId: 'lab-8', x: 100.4, y: 100.4 },
      { op: 'block.resize', blockId: 'lab-8', w: 200.3, h: 200.3 },
    ] })).toMatchObject({ overlaps: [], outOfBounds: [] })

    const lab = project.pageLayout(pageId).blocks[0]
    const right = { ...lab, id: 'right', frame: { ...lab.frame, x: 300.7, y: -1e-10 } }
    const below = { ...lab, id: 'below', frame: { ...lab.frame, x: -1e-10, y: 300.7 } }
    expect(project.edit({ operationId: 'block-edge', expectedRevision: 1, operations: [
      { op: 'page.update', pageId, patch: { width: 600, height: 600 } },
      { op: 'block.place', block: right },
      { op: 'block.place', block: below },
    ] })).toMatchObject({ overlaps: [], outOfBounds: [] })
  })

  it.each([
    { patch: { width: 1000 }, movie: { right: 68, bottom: 0 }, caption: { right: 515, bottom: 0 } },
    { patch: { height: 600 }, movie: { right: 0, bottom: 178 }, caption: { right: 0, bottom: 53 } },
  ])('仅改页面尺寸 $patch 也报告全部存量块的越界和重叠', ({ patch, movie, caption }) => {
    const project = independentProject()
    project.edit({ operationId: 'share', expectedRevision: 0, operations: place })
    const receipt = project.edit({ operationId: 'resize-page', expectedRevision: 1, operations: [
      { op: 'page.update', pageId: 'crossota', patch },
    ] })
    expect(receipt.outOfBounds).toEqual([
      { pageId: 'crossota', blockId: 'movie', left: 0, top: 0, ...movie },
      { pageId: 'crossota', blockId: 'caption', left: 0, top: 0, ...caption },
      { pageId: 'crossota', blockId: 'lab-12', left: 17, top: 0, right: 0, bottom: 0 },
    ])
    expect(receipt.overlaps).toEqual([{
      pageId: 'crossota', blockId: 'movie', otherBlockId: 'lab-12',
      rect: { x: 83, y: 154, w: 600, h: 440 }, area: 264000,
    }])
  })

  it('整页复制只报告新页的越界和重叠，改标题不重报原页', () => {
    const project = independentProject()
    project.edit({ operationId: 'share', expectedRevision: 0, operations: place })
    const receipt = project.edit({ operationId: 'copy-page', expectedRevision: 1, operations: [
      { op: 'page.update', pageId: 'crossota', patch: { title: '原页' } },
      { op: 'page.duplicate', pageId: 'crossota', newPageId: 'copy', path: 'pages/copy.html' },
    ] })
    expect(receipt.outOfBounds).toEqual([{
      pageId: 'copy', blockId: 'copy:lab-12', left: 17, top: 0, right: 0, bottom: 0,
    }])
    expect(receipt.overlaps).toEqual([{
      pageId: 'copy', blockId: 'copy:movie', otherBlockId: 'copy:lab-12',
      rect: { x: 83, y: 154, w: 600, h: 440 }, area: 264000,
    }])
  })

  it('整页复制保留共享视图，独立副本与聚焦目标随新页分开', () => {
    const project = independentProject()
    const before = project.snapshot()
    const copyPath = 'modules/private.html'
    const link = { id: 'depth', from: { path: pressurePath, field: 'depth' }, to: { path: copyPath, field: 'depth' } }
    project.edit({ operationId: 'copy', expectedRevision: 0, operations: [
      { op: 'block.duplicate', blockId: 'lab-8', newBlockId: 'private', copyPath },
      { op: 'block.group', blockIds: ['lab-8', 'private'], groupId: 'pair' },
      { op: 'camera.add', camera: { ...focus, pageId: pressure.key, blockId: 'private' } },
      { op: 'binding.link', binding: link },
      { op: 'page.duplicate', pageId: pressure.key, newPageId: 'copy', path: 'pages/copy.html' },
    ] })
    const [shared, independent] = project.pageLayout('copy').blocks
    expect(shared).toMatchObject({ path: pressurePath, shared: true, groupId: 'pair' })
    expect(independent).toMatchObject({ shared: false, groupId: 'pair' })
    expect(independent.path).not.toBe(copyPath)
    expect(project.blockSource(independent.id)).toBe(original)
    expect(project.snapshot().canvas.cameras[1]).toMatchObject({ pageId: 'copy', blockId: independent.id })
    expect(project.snapshot().bindings.links).toEqual([link])
    project.undo()
    expect(project.snapshot()).toStrictEqual(before)
  })

  it('全流程占一步，撤销后重做，四份关系文件与标准源码在新会话冷开', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guoling-0a5-'))
    function save(): ProjectData {
      const project = independentProject()
      const before = project.snapshot()
      const operations = [...reorder, ...place, ...adjust, ...zoom]
      project.edit({ operationId: 'all', expectedRevision: 0, operations })
      expect(project.undoDepth).toBe(1)
      expect(project.undo()).toBe(true)
      expect(project.snapshot()).toStrictEqual(before)
      expect(project.undoDepth).toBe(0)
      project.edit({ operationId: 'again', expectedRevision: project.revision, operations })
      project.replaceSource(pressurePath, changed, project.revision)
      project.saveToDirectory(dir)
      return project.snapshot()
    }
    try {
      const saved = save()
      expect(readdirSync(join(dir, '.guoling')).sort()).toEqual(['bindings.json', 'canvas.json', 'deck.json', 'manifest.json'])
      const cold = ProjectEditPrototype.loadFromDirectory(dir)
      expect(cold.snapshot()).toStrictEqual(saved)
      checkNavigation(cold)
      expect(cold.snapshot().canvas.cameras).toEqual([focus])
      expect(cold.snapshot().canvas.states.map(s => [s.pageId, s.id])).toEqual([
        ['evidence', 'observation'], ['evidence', 'interpretation'], ['evidence', 'question'],
      ])
      expect(cold.snapshot().canvas.blocks.filter(b => b.shared && b.path === pressurePath).map(b => b.pageId))
        .toEqual(['pressure', 'crossota'])
      expect(cold.blockSource('lab-8')).toBe(changed)
      expect(cold.blockSource('lab-12')).toBe(changed)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('组二 · 自由 HTML 按需提取', () => {
  const first = { fromPageId: pressure.key, pageHTML: '<p>第一页</p>', modulePath: labPath, moduleHTML: original }
  const second = {
    fromPageId: encounter.key, pageHTML: '<p>第二页</p>', modulePath: 'modules/second.html', moduleHTML: '<p>第二块</p>',
  }
  const operations: Operations = [first, second].flatMap(({ modulePath: path }, i) => [
    { op: 'block.place', block: { id: 'here-' + i, pageId: pressure.key, path, frame: labFrame } },
    { op: 'block.place', block: { id: 'there-' + i, pageId: encounter.key, path, frame: movieFrame } },
  ])
  const extractTwo = { operationId: 'extract-two', expectedRevision: 0, operations }

  it('不同页面向同一物理路径写入时整批回滚，包括仅大小写不同的引用', () => {
    for (const path of [pages[7].path, pages[7].path.toUpperCase()]) {
      const data = independentProject().snapshot()
      data.deck.pages[11].path = path
      const project = new ProjectEditPrototype(data)
      const before = project.snapshot()
      expect(() => project.edit({ ...extractTwo, fileMutations: [first, second] })).toThrow('duplicate-from-page-path')
      expect(project.snapshot()).toStrictEqual(before)
      expect(project.revision).toBe(0)
      expect(project.undoDepth).toBe(0)
    }
  })

  it.each([
    { duplicate: { fromPageId: pressure.key }, error: 'duplicate-from-page-id' },
    { duplicate: { modulePath: labPath }, error: 'duplicate-module-path' },
  ])('同批提取拒绝重复 $duplicate，整批回滚后可用原编号重试', ({ duplicate, error }) => {
    const project = independentProject()
    const before = project.snapshot()
    expect(() => project.edit({ ...extractTwo, fileMutations: [first, { ...second, ...duplicate }] })).toThrow(error)
    expect(project.snapshot()).toStrictEqual(before)
    expect(project.revision).toBe(0)
    expect(project.undoDepth).toBe(0)
    expect(project.edit({ ...extractTwo, fileMutations: [first, second] }).revision).toBe(1)
    expect(project.snapshot().files).toMatchObject({
      [pages[7].path]: first.pageHTML, [pages[11].path]: second.pageHTML,
      [first.modulePath]: first.moduleHTML, [second.modulePath]: second.moduleHTML,
    })
  })

  it('从原始 srcdoc 提取、双页共享与实点，失败不留残件，成功后一步还原', () => {
    const freePages = [pages[7], pages[11]]
    const [source, target] = freePages
    const embedded = original.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    const html = `<!doctype html><html lang="zh"><head><title>水的压力</title></head><body>
<main><h1>越往下，水从每一面压来。</h1>
<iframe title="压力实验" srcdoc="${embedded}"></iframe>
<p>模型深度只改变实验读数，不改变旅程位置。</p></main></body></html>`
    const project = new ProjectEditPrototype({
      manifest: { ...manifest, entry: source.path },
      deck: { pages: freePages, toc: buildToc(freePages) },
      canvas: { blocks: [], cameras: [], states: [] }, bindings: { links: [] },
      files: { [source.path]: html, [target.path]: '<!doctype html><h1>3700米的相遇</h1><p>一只水母，悬停在深处。</p>' },
    })
    const before = project.snapshot()
    const dom = new JSDOM(before.files[source.path])
    const { document } = dom.window
    expect(document.querySelector('[id]')).toBeNull()
    expect(Object.values(before.files).join('')).not.toMatch(/data-(gl|cw)-/i)
    const experiment = document.querySelector('iframe')!
    const moduleHTML = experiment.srcdoc
    expect(moduleHTML).toBe(original)
    experiment.removeAttribute('srcdoc')
    experiment.src = posix.relative(posix.dirname(source.path), labPath)
    const pageHTML = dom.serialize()
    dom.window.close()

    const request: ProjectEditInput = {
      operationId: 'extract', expectedRevision: 0,
      fileMutations: [{ fromPageId: source.id, pageHTML, modulePath: labPath, moduleHTML }],
      operations: [
        { op: 'block.place', block: { id: 'here', pageId: source.id, path: labPath, shared: true, frame: labFrame } },
        { op: 'block.place', block: { id: 'there', pageId: target.id, path: labPath, shared: true, frame: movieFrame } },
      ],
    }
    expect(() => project.edit({ ...request, operationId: 'incomplete', operations: request.operations.slice(0, 1) }))
      .toThrow('incomplete-extraction')
    expect(project.snapshot()).toStrictEqual(before)
    expect(project.revision).toBe(0)
    expect(project.undoDepth).toBe(0)

    expect(project.edit(request).revision).toBe(1)
    expect(project.undoDepth).toBe(1)
    const extracted = project.snapshot()
    expect(extracted.files[labPath]).toBe(original)
    expect(extracted.files[source.path]).not.toContain('srcdoc')
    const ref = JSDOM.fragment(extracted.files[source.path]).querySelector('iframe')!.getAttribute('src')!
    expect(posix.join(posix.dirname(source.path), ref)).toBe(labPath)
    expect(extracted.files[target.path]).toBe(before.files[target.path])
    expect(extracted.canvas.blocks).toHaveLength(2)
    expect(() => project.edit({ ...request, fileMutations: [{
      fromPageId: source.id, pageHTML, modulePath: labPath, moduleHTML: '换源',
    }] })).toThrow('operation-payload-mismatch')

    const a = runLab(project, source.id, labPath)
    const b = runLab(project, target.id, labPath)
    try {
      a.click(1000)
      expect(b.reading()).toEqual(['4,000', '40.3', '398'])
      b.click(0)
      // The author rounds 100.2376 atm to 100, within 1 atm of the brief's estimate.
      expect(a.reading()).toEqual(['1,000', '10.2', '100'])
      expect(Math.abs(Number(a.reading()[2]) - 101)).toBeLessThanOrEqual(1)
      expect(b.reading()).toEqual(['0', '0.10', '1'])
      console.log('pressureHTML [m, MPa, atm]', a.reading(), b.reading())
    } finally {
      a.close()
      b.close()
    }

    expect(project.undo()).toBe(true)
    const restored = project.snapshot()
    expect(restored.canvas).toStrictEqual(before.canvas)
    expect(Object.hasOwn(restored.files, labPath)).toBe(false)
    expect(Buffer.from(restored.files[source.path])).toEqual(Buffer.from(html))
    expect(restored).toStrictEqual(before)
    expect(project.undoDepth).toBe(0)
  })
})

it('project.edit 仅公开五类结构动词，工程关系不收正文或内部表现字段', () => {
  const schema = JSON.stringify(projectEditJSONSchema)
  const bytes = Buffer.byteLength(schema, 'utf8')
  console.log(`project.edit JSON Schema: ${bytes} bytes (UTF-8)`)
  expect(bytes).toBeGreaterThan(0)
  expect(schema).not.toMatch(/style|formula|animation|stateMachine|interaction|domNodes/i)
  const verbs = Array.from(schema.matchAll(/"const":"([^"]+)"/g), m => m[1])
  expect(verbs).toEqual([
    'page.add', 'page.move', 'page.duplicate', 'page.remove', 'page.update',
    'block.place', 'block.move', 'block.resize', 'block.group', 'block.ungroup', 'block.duplicate', 'block.remove',
    'camera.add', 'camera.update', 'camera.remove', 'state.add', 'state.update', 'state.remove',
    'binding.link', 'binding.unlink', 'binding.update',
  ])
  const { deck, canvas } = independentProject().snapshot()
  expect(deckSchema.safeParse({ ...deck, pages: [{ ...pages[7], html: original }] }).success).toBe(false)
  expect(canvasSchema.safeParse({ ...canvas, blocks: [{ ...canvas.blocks[0], nodes: [] }] }).success).toBe(false)
  expect(projectEditInputSchema.safeParse({
    operationId: 'style', expectedRevision: 0,
    operations: [{ op: 'page.update', pageId: 'pressure', patch: { style: {} } }],
  }).success).toBe(false)
})
