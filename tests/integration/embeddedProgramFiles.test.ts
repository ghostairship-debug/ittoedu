// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { authorSpotEdits, authorSpotGeometryEdits, authorSpotImageEdits } from '../../src/core/components/authoring/componentAuthorEdits'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { localProgramVersion, planProgramAdoption } from '../../src/core/course/embeddedProgram'
import { planProgramMemberEdit, programMemberPath, programMemberText } from '../../src/core/course/embeddedProgramFiles'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { prepareEmbeddedProgramFiles } from '../../src/main/workbench/htmlImport/embeddedProgramFiles'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { packProgramOriginal, packProgramWithCanvas } from '../../src/renderer/composition/programOriginal'
import { resourceContentSha256 } from '../../src/shared/resourceContent'
import type { DocumentModel } from '../../src/shared/workbench/document'
import type { ComponentAuthorSpot } from '../../src/shared/contracts/component-platform'

type Course = Extract<DocumentModel, { kind: 'course-v10' }>
const driver = new CourseV10Driver()
const entry = '活动/路线.html', code = '活动/vote.js', map = '图/地图.svg'
const html = '<h1 id="title">路线投票</h1><img src="../图/地图.svg"><script src="vote.js"></script>'
const vote = (count: number) => 'const finish=' + count + ';\r\n'
const svg = (color: string) => '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><circle fill="' + color + '" r="3"/></svg>'
const card = (model: Course) => model.project.instances.card
const raw = (model: Course, path: string) => model.resources.assets[card(model).authoring!.programOriginal!.files.find(f => f.path === path)!.assetId]
function apply(model: Course, { edits, readPaths = [] }: { edits: ReturnType<typeof planProgramAdoption>['edits']; readPaths?: string[][] }) {
  const command = captureComponentOperation(model.project, edits, readPaths, { resources: model.resources })
  return driver.load(driver.serialize(driver.apply(model, command))) as Course
}

async function sample(markup = html) {
  const source = new Map([[entry, markup], [code, '\uFEFF' + vote(3)], [map, svg('red')], ['活动/site.css', 'p { color: blue }']])
  const read = await readVersionProgramFiles({ paths: [...source.keys()], async read(path) {
    if (!source.has(path)) throw new Error(path)
    return Buffer.from(source.get(path)!)
  } }, entry)
  const project = createBlankCourseProjectV10()
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.instances.card = { id: 'card', definitionId: HTML_PROGRAM_DEFINITION.id, data: { html: '' },
    frame: { width: 480, height: 270, transform: [1, 0, 0, 1, 12, 36] } }
  project.instances[project.rootIds[0]].childIds = ['card']
  const model: Course = { kind: 'course-v10', project, resources: { assets: {}, components: {} } }
  const prepared = await prepareWorkspaceProgram({ ...read, instance: card(model), assetVersions: {} })
  return apply(model, planProgramAdoption(model, card(model), { source: { ...prepared, version: read.version,
    paths: read.paths, original: captureProgramOriginal(entry, read.entryBytes, read.siblingFiles) } }))
}

it('updates the embedded script and picture in one operation, keeping the editor records, workbook and placement on reopen', async () => {
  const model = await sample()
  const book = await createXlsx({ format: 'xlsx', operation: 'create', sheets: [{ name: '报名', rows: [[23]] }] })
  model.resources.assets.book = book
  model.project.assets.book = { id: 'book', path: 'workbooks/book.xlsx', workbookVersion: resourceContentSha256(book) }
  const author = card(model).authoring!
  author.workbookProgram = { assetId: 'book', sheet: '报名', read: ['A1'], values: JSON.stringify({ name: '报名', cells: { A1: 23 } }) }
  author.records = { title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0, attributes: { id: 'title' } }],
    baseline: '路线投票' }, overrides: { text: '乙班手改标题', style: { color: 'green' } } } }
  const plan = await planProgramMemberEdit(model, 'card', { [code]: vote(5), [map]: svg('blue') }, prepareEmbeddedProgramFiles)
  expect(plan.readPaths).toContainEqual(['instances', 'card', 'authoring'])
  for (const file of author.programOriginal!.files) expect(plan.readPaths).toContainEqual(['assets', file.assetId])
  const result = apply(model, plan), page = card(result), data = page.data as WebData
  expect(data.html).toContain('finish=5')
  expect(data.html).not.toContain('finish=3')
  expect(Buffer.from(raw(result, code))).toEqual(Buffer.from('\uFEFF' + vote(5)))
  expect(raw(result, entry)).toEqual(raw(model, entry))
  const updated = 'cw-resource:' + resourceContentSha256(raw(result, map))
  expect(data.html).toContain(updated)
  expect(Buffer.from(result.resources.assets[data.resourceBindings![updated]]).toString()).toBe(svg('blue'))
  expect(page.authoring?.programOriginal?.adopted).toBe(localProgramVersion(page, result.resources.assets))
  expect(page.authoring?.programLink).toBeUndefined()
  expect(page.authoring?.records).toEqual(author.records)
  expect(page.authoring?.workbookProgram).toEqual(author.workbookProgram)
  expect(page.frame).toEqual(card(model).frame)
  expect(result.resources.assets.book).toEqual(book)
})

it('keeps a removed script available to edit and reinstalls its latest bytes even when the active version did not change', async () => {
  const model = await sample()
  delete card(model).authoring!.programOriginal!.adopted
  const update = async (m: Course, changes: Record<string, string>) => apply(m, await planProgramMemberEdit(m, 'card', changes, prepareEmbeddedProgramFiles))
  const removed = await update(model, { [entry]: html.split('<script')[0] })
  const edited = await update(removed, { [code]: vote(7) })
  expect(card(edited).authoring?.programOriginal?.version).toBe(card(removed).authoring?.programOriginal?.version)
  expect(programMemberText(code, raw(edited, code))).toBe(vote(7))
  expect(card(edited).data).toEqual(card(removed).data)
  const restored = await update(edited, { [entry]: html })
  expect((card(restored).data as WebData).html).toContain('finish=7')
})

it('uses the actual canvas text in the editable entry, subsequent script changes and standalone source without flattening the files', async () => {
  const model = await sample()
  const data = card(model).data as WebData
  const start = data.html.indexOf('路线投票')
  const text = '夜读 & <加场>'
  const edited = apply(model, { edits: authorSpotEdits(model.project, { kind: 'text', instanceId: 'card',
    initialValue: '路线投票', sourceRegion: { kind: 'data', path: ['html'], start, end: start + 4, encoding: 'html-text' },
  }, text, model.resources) })
  const projected = html.replace('路线投票', '夜读 &amp; &lt;加场&gt;')
  expect(componentProjectFiles(edited.project, edited.resources).find(file => file.programMember?.path === entry)?.content).toBe(projected)
  expect(strFromU8(unzipSync((await packProgramOriginal(edited, 'card')).bytes)[entry])).toBe(html)
  expect(strFromU8(unzipSync((await packProgramWithCanvas(edited, 'card')).bytes)[entry])).toBe(projected)
  const image = 'cw-resource:' + resourceContentSha256(raw(edited, map))
  card(edited).authoring!.records = {
    cover: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'img', index: 1 }], baseline: image },
      overrides: { geometry: { translateX: 23, translateY: -17 } } },
  }
  const result = apply(edited, await planProgramMemberEdit(edited, 'card', { [code]: vote(7) }, prepareEmbeddedProgramFiles))
  expect(programMemberText(entry, raw(result, entry))).toBe(projected)
  expect((card(result).data as WebData).html).toContain('夜读 &amp; &lt;加场&gt;')
  const pack = await packProgramWithCanvas(result, 'card')
  const files = unzipSync(pack.bytes)
  expect(pack.notices).toEqual([])
  expect(strFromU8(files[entry])).toBe(projected.replace('地图.svg"', '地图.svg" style="translate: 23px -17px;"'))
  expect(strFromU8(files[map])).toBe(svg('red'))
  expect(strFromU8(files[code])).toContain('finish=7')
})

it('retains the exact duplicate chosen for a drag and a cleared caption over an inlined stylesheet', async () => {
  const added = await sample('<link rel="stylesheet" href="site.css"><p>左</p><p>相同</p><p>相同</p>' + html)
  const source = (card(added).data as WebData).html, start = source.lastIndexOf('相同')
  const spot = { id: 'picked', instanceId: 'card', mountGeneration: 1, authorKey: 'second', kind: 'text' as const,
    bindingStatus: 'source-required' as const, initialValue: '相同',
    binding: { kind: 'dom' as const, path: [{ tag: 'p', index: 2 }], textIndex: 0, baseline: '相同' },
    sourceRegion: { kind: 'data' as const, path: ['html'], start, end: start + 2, encoding: 'html-text' as const },
    localBounds: { width: 100, height: 30, transform: [1, 0, 0, 1, 0, 30] } } satisfies ComponentAuthorSpot
  const moved = apply(added, { edits: authorSpotGeometryEdits(added.project, spot, { translateX: 42 }) })
  const caption = source.indexOf('左')
  const cleared = apply(moved, { edits: authorSpotEdits(moved.project, { instanceId: 'card', kind: 'text', initialValue: '左',
    sourceRegion: { ...spot.sourceRegion, start: caption, end: caption + 1 } }, '', moved.resources) })
  const result = apply(cleared, await planProgramMemberEdit(cleared, 'card', { [code]: vote(6) }, prepareEmbeddedProgramFiles))
  const packed = await packProgramWithCanvas(result, 'card')
  expect(strFromU8(unzipSync(packed.bytes)[entry])).toContain('<p></p><p>相同</p><p data-cw-author-key="second" style="translate: 42px 0px;">相同</p>')
})

it('retains a moved and replaced image on the GLX and in external HTML after changing a separate script', async () => {
  const model = await sample(), page = card(model)
  const image = 'cw-resource:' + resourceContentSha256(raw(model, map))
  const start = (page.data as WebData).html.indexOf(image)
  const spot: ComponentAuthorSpot = { id: 'i', mountGeneration: 1, instanceId: 'card', authorKey: 'cover', kind: 'image',
    bindingStatus: 'bound', initialValue: image, binding: { kind: 'dom', path: [{ tag: 'img', index: 1 }], baseline: image },
    sourceRegion: { kind: 'data', path: ['html'], start, end: start + image.length, encoding: 'html-attribute' },
    localBounds: { width: 8, height: 8, transform: [1, 0, 0, 1, 0, 0] } }
  const moved = apply(model, { edits: authorSpotGeometryEdits(model.project, spot, { translateX: 31 }) })
  const replacement = { meta: { id: 'new-image', path: 'assets/new.svg', mimeType: 'image/svg+xml' }, bytes: Buffer.from(svg('gold')) }
  const replace = (value: string) => authorSpotImageEdits(moved.project, { ...spot, initialValue: value }, replacement, moved.resources)
  expect(() => replace('stale')).toThrow('HTML内容已变化')
  const swapped = apply(moved, { edits: replace(image) })
  const result = apply(swapped, await planProgramMemberEdit(swapped, 'card', { [code]: vote(9) }, prepareEmbeddedProgramFiles))
  const author = card(result).authoring!
  expect(author.resourceBindings![author.records!.cover.overrides.src!]).toBe('new-image')
  expect(author.records!.cover.overrides.geometry).toEqual({ translateX: 31 })
  const files = unzipSync((await packProgramWithCanvas(result, 'card')).bytes)
  const index = strFromU8(files[entry])
  expect(index).toContain('data:image/svg+xml;base64,' + replacement.bytes.toString('base64'))
  expect(index).toContain('translate: 31px 0px')
  expect(index).not.toContain('cw-resource:')
  expect(strFromU8(files[code])).toContain('finish=9')
})

it('does not prepare unchanged or absent files, rejects linked sources and protects divergent local code', async () => {
  const model = await sample()
  const run = vi.fn(prepareEmbeddedProgramFiles)
  const plan = (path: string, text: string) => planProgramMemberEdit(model, 'card', { [path]: text }, run)
  expect((await plan(code, vote(3))).edits).toEqual([])
  await expect(plan('活动/其他.js', vote(4))).rejects.toThrow('只能编辑已有文件')
  const author = card(model).authoring!
  author.programLink = { version: 'v1', adopted: 'baseline', path: entry, paths: [], mode: 'manual' }
  await expect(plan(code, vote(4))).rejects.toThrow('先解除关联')
  delete author.programLink
  expect(run).not.toHaveBeenCalled()
  await expect(plan(entry, '<script src="missing.js"></script>')).rejects.toThrow('missing.js')
  card(model).data = { html: '<p>编辑过的程序</p>' }
  await expect(plan(code, vote(4))).rejects.toThrow('请直接修改当前网页源码')
  expect(programMemberText(code, raw(model, code))).toBe(vote(3))
  delete model.resources.assets[author.programOriginal!.files[0].assetId]
  await expect(plan(code, vote(4))).rejects.toThrow('原稿缺少')
})

it('offers source editing only for UTF-8 text members', () => {
  for (const path of ['a.htm','b.HTML','子目录/a.css','b.js','c.mjs','d.ts','地图.svg','e.json','f.txt']) {
    expect(programMemberPath(path)).toBe(true)
    expect(programMemberText(path, Buffer.from('\uFEFF中文\r\n'))).toBe('中文\r\n')
  }
  expect(programMemberText('图片.png', Buffer.from('not writable'))).toBeUndefined()
  expect(programMemberText('vote.js', Uint8Array.of(0xff))).toBeUndefined()
  expect(programMemberText('vote.js', Uint8Array.of(0))).toBeUndefined()
})
