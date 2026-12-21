// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { HTML_PROGRAM_DEFINITION, type WebData } from '../../src/components/web/data'
import { collectWebNetworkResourceFacts } from '../../src/components/web/resources'
import { authorSpotEdits, authorSpotGeometryEdits, authorSpotImageEdits, authorSpotStyleEdits } from '../../src/core/components/authoring/componentAuthorEdits'
import { componentProjectFiles } from '../../src/core/projectFiles/componentPlatform/projection'
import { projectHtmlSourceResources } from '../../src/core/projectFiles/componentPlatform/sourceResources'
import { planProgramView } from '../../src/core/course/programView'
import { courseObjectRemovalEdits, prepareCourseObjectPaste } from '../../src/core/course/courseObjectEdits'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { localProgramVersion, planProgramAdoption } from '../../src/core/course/embeddedProgram'
import { planProgramMemberEdit, programMemberPath, programMemberText } from '../../src/core/course/embeddedProgramFiles'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { CourseV10Driver } from '../../src/core/drivers/CourseV10Driver'
import { prepareWorkspaceProgram } from '../../src/main/workbench/contentApply/workspaceProgram'
import { prepareEmbeddedProgramFiles } from '../../src/main/workbench/htmlImport/embeddedProgramFiles'
import { captureProgramOriginal } from '../../src/main/workbench/htmlImport/programOriginal'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { captureHtmlClosure } from '../../src/main/workbench/htmlImport/readHtmlClosure'
import { readVersionProgramFiles } from '../../src/main/workbench/htmlImport/workspaceProgramFiles'
import { createXlsx } from '../../src/main/workbench/office/xlsxContent'
import { packProgramOriginal, packProgramWithCanvas, standaloneProgramHtml } from '../../src/renderer/composition/programOriginal'
import type { CourseInteractionSelection } from '../../src/renderer/documents/interactionSelection'
import { programFieldCandidates, rebuiltProgramField } from '../../src/renderer/documents/programFieldSource'
import { projectWorkbookRuntime } from '../../src/shared/workbench/workbookRuntime'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { decodeHtmlSource } from '../../src/shared/html/sourceEncoding'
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

async function sample(markup = html, extra: Record<string, string> = {}) {
  const source = new Map([[entry, markup], [code, '\uFEFF' + vote(3)], [map, svg('red')], ['活动/site.css', 'p { color: blue }']])
  for (const [name, text] of Object.entries(extra)) source.set(name, text)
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

it('moves a script and its reference in one embedded edit without leaving a second original', async () => {
  const model = await sample(), moved = '活动/score.js'
  const plan = await planProgramMemberEdit(model, 'card', { [entry]: html.replace('vote.js', 'score.js'), [code]: null },
    prepareEmbeddedProgramFiles, { [moved]: vote(7) })
  const revised = apply(model, plan)
  const names = (doc: Course) => card(doc).authoring!.programOriginal!.files.map(file => file.path)
  expect(names(revised)).not.toContain(code)
  expect(names(revised)).toEqual(expect.arrayContaining([moved, entry, map]))
  expect(new TextDecoder().decode(raw(revised, moved))).toBe(vote(7))
  expect(names(model)).toContain(code)
  await expect(planProgramMemberEdit(model, 'card', { [entry]: null }, prepareEmbeddedProgramFiles)).rejects.toThrow('入口')
})

it('follows a rebuilt JSX source field but never a same-valued export behind the same alias', async () => {
  const model = await sample()
  const view = async (origin: string, limit = 2) => apply(model, await planProgramMemberEdit(model, 'card',
    { [entry]: html + '<p data-gate="' + origin + '">每户 ' + limit + ' 人</p>' }, prepareEmbeddedProgramFiles, {
      '活动/Guide.tsx': 'import { ' + origin + ' as row } from "./limits.ts"; const view = <p>每户 {row.cap} 人</p>',
      '活动/limits.ts': 'export const west = { cap: 2 }; export const east = { cap: ' + limit + ' }',
    }))
  const selection: CourseInteractionSelection = { kind: 'author-field', instanceId: 'card',
    field: { kind: 'text', initialValue: '2', binding: { kind: 'dom', path: [{ tag: 'p', index: 0 }], baseline: '2' } } }
  const neighbors = { instanceId: 'card', authorKey: 'mounted', before: '每户 ', after: ' 人' }
  const initial = await view('east')
  const hits = programFieldCandidates(selection, card(initial), initial.resources.assets, 'p', '2', neighbors)
  expect(hits.map(h => h.label)).toEqual(['row.cap'])
  const next = await view('east', 3)
  expect(rebuiltProgramField(selection, card(next), next.resources.assets)?.baseline).toBe('3')
  const other = await view('west')
  expect(rebuiltProgramField(selection, card(other), other.resources.assets)).toBeUndefined()
})

it('retires only explicitly adopted text while retaining its presentation in the same source edit', async () => {
  const model = await sample()
  const binding = (tag: string, baseline: string) => ({ kind: 'dom' as const, path: [{ tag, index: 0 }], baseline })
  const presentation = { style: { color: 'red' }, geometry: { translateX: 21, translateY: 3 } }
  const records = card(model).authoring!.records = {
    heading: { kind: 'text', binding: binding('h2', '旧题'), overrides: { text: '新题', ...presentation } },
    action: { kind: 'text', binding: binding('button', '展开'), overrides: { text: '指引' } },
    other: { kind: 'text', binding: binding('p', '原文'), overrides: { text: '手改' } },
  }
  const source = { [code]: 'const labels = ["新题", "指引"]' }
  const ordinary = apply(model, await planProgramMemberEdit(model, 'card', source, prepareEmbeddedProgramFiles))
  expect(card(ordinary).authoring!.records).toEqual(records)
  const result = apply(model, await planProgramMemberEdit(model, 'card', source, prepareEmbeddedProgramFiles,
    undefined, ['heading', 'action']))
  expect(card(result).authoring!.records).toEqual({
    heading: { kind: 'text', binding: binding('h2', '新题'), overrides: presentation }, other: records.other,
  })
  expect(new TextDecoder().decode(raw(result, code))).toBe(source[code])
})

it('keeps an authored JSON sibling, but supplies current readings for an unclaimed workbook fetch', async () => {
  const markup = '<script>fetch("./workbook.json").then(r=>r.json())</script>'
  const model = await sample(markup, { '活动/workbook.json': '{"note":"原文件"}' })
  const page = card(model), values = { name: '报名', cells: { A1: 23 } }
  page.authoring!.workbookSnapshot = JSON.stringify(values)
  const files = async () => unzipSync((await packProgramWithCanvas(model, 'card')).bytes)
  expect(strFromU8((await files())['workbook.json'])).toBe('{"note":"原文件"}')

  page.authoring = { workbookSnapshot: JSON.stringify(values) }
  page.data = { html: markup }
  const copy = await files()
  expect(strFromU8(copy['index.html'])).toBe(markup)
  expect(JSON.parse(strFromU8(copy['workbook.json']))).toEqual(values)
  const standalone = await standaloneProgramHtml(model, 'card')
  const reopen = (text: string) => readVersionProgramFiles({ paths: ['index.html'], async read(path) {
    if (path === 'index.html') return Buffer.from(text)
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  } }, 'index.html')
  expect((await reopen(standalone.html)).paths).toEqual([])
  await expect(reopen(markup)).rejects.toThrow('workbook.json')
  page.data = { html: '<script>const settings={workbook: 1}; console.log(settings.workbook)</script>' + markup }
  expect(JSON.parse(strFromU8((await files())['workbook.json']))).toEqual(values)
  page.data = { html: markup }
  for (const source of [(projectWorkbookRuntime(page).data as WebData).html, (await standaloneProgramHtml(model, 'card')).html]) {
    const other = vi.fn(), window = { fetch: other }
    new Function('window', /<script[^>]*>(.*?)<\/script>/s.exec(source)![1])(window)
    expect(await (await window.fetch('./workbook.json')).json()).toEqual(values)
    window.fetch('./other.json')
    expect(other.mock.calls).toEqual([['./other.json', undefined]])
  }
  page.data = { html: '<script>function f(fetch){fetch("./workbook.json")}</script>' }
  expect(Object.keys(await files())).toEqual(['index.html'])
})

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

it('restores the local image path after entry.html adds a node and revises the script using the project asset id', async () => {
  const source = '<main><img src="../图/地图.svg"></main><script>const finish=3;</script>'
  const model = await sample(source), page = card(model), data = page.data as WebData
  const byHash = 'cw-resource:' + resourceContentSha256(raw(model, map))
  const id = data.resourceBindings![byHash], byId = 'cw-resource:' + id
  expect(data.html).toContain(`src="${byHash}"`)
  const projected = projectHtmlSourceResources(data.html, model.project, page)
  expect(projected).toContain(`src="${byId}"`)
  const revise = (text: string) => text.replace('<main>', '<main><p>新增一站</p>').replace('finish=3', 'finish=4')
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['resourceBindings'], value: { ...data.resourceBindings, [byId]: id } },
    { type: 'data.set', instanceId: 'card', path: ['html'], value: revise(projected) },
  ] })
  const files = unzipSync((await packProgramWithCanvas(edited, 'card')).bytes)
  expect(strFromU8(files[entry])).toBe(revise(source))
  expect(strFromU8(files[map])).toBe(svg('red'))
  expect(componentProjectFiles(edited.project, edited.resources).find(file => file.programMember?.path === entry)?.content).toBe(revise(source))
  expect(card(edited).data).toMatchObject({ html: revise(projected), resourceBindings: { [byHash]: id, [byId]: id } })
  expect(programMemberText(entry, raw(edited, entry))).toBe(source)
})

it('exports canvas media from a retained directory without changing the original clip or its other links', async () => {
  const clip = '图/clip.mp4', video = '../图/clip.mp4'
  const inline = 'data:audio/ogg;base64,' + Buffer.from('old audio').toString('base64')
  const source = `<video controls poster="../图/地图.svg"><source src="${video}#t=2,4"></video>` +
    `<video src="other.mp4"></video><audio src="${inline}"></audio><a href="${video}">原片</a><script src="vote.js"></script>`
  const model = await sample(source, { [clip]: 'old clip', '活动/other.mp4': 'other' })
  const movie = Buffer.from('new clip'), sound = Buffer.from('new audio')
  const result = apply(model, { edits: [
    { type: 'asset.add', asset: { id: 'movie', path: 'assets/new.mp4', mimeType: 'video/mp4' }, bytes: movie },
    { type: 'asset.add', asset: { id: 'sound', path: 'assets/new.ogg', mimeType: 'audio/ogg' }, bytes: sound },
    { type: 'authoring.set', instanceId: 'card', path: ['resourceBindings'], value: {
      ['cw-resource:' + resourceContentSha256(raw(model, clip))]: 'movie',
      ['cw-resource:' + resourceContentSha256(Buffer.from('old audio'))]: 'sound',
    } },
  ] })
  const files = unzipSync((await packProgramWithCanvas(result, 'card')).bytes)
  expect(strFromU8(files[entry])).toBe(source.replace(video + '#t=', 'data:video/mp4;base64,' + movie.toString('base64') + '#t=')
    .replace(inline, 'data:audio/ogg;base64,' + sound.toString('base64')))
  expect(strFromU8(files[clip])).toBe('old clip')
  expect(strFromU8(unzipSync((await packProgramOriginal(result, 'card')).bytes)[entry])).toBe(source)
})

it('refuses to export an internal image reference without a corresponding file in the source folder', async () => {
  const model = await sample('<main><img src="../图/地图.svg"></main>')
  const data = card(model).data as WebData
  const edited = apply(model, { edits: [
    { type: 'asset.add', asset: { id: 'other', path: 'assets/other.svg', mimeType: 'image/svg+xml' }, bytes: Buffer.from(svg('blue')) },
    { type: 'data.set', instanceId: 'card', path: ['resourceBindings'], value: { ...data.resourceBindings, 'cw-resource:other': 'other' } },
    { type: 'data.set', instanceId: 'card', path: ['html'], value: data.html.replace('</main>', '<img src="cw-resource:other"></main>') },
  ] })
  await expect(packProgramWithCanvas(edited, 'card')).rejects.toThrow()
})

async function reexport(source: string, images: Record<string, string>) {
  const siblingFiles = new Map(Object.entries(images).map(([name, image]) => [name, Buffer.from(image)]))
  const closure = await captureHtmlClosure({ html: source, siblingFiles, portableData: true })
  const warnings: string[] = []
  const bytes = await preparePortableHtml({ filename: '路线.html', text: source, closure },
    { async compile() { throw new Error('Unexpected module') } }, warnings)
  const { window } = new JSDOM(bytes, { runScripts: 'dangerously' })
  try {
    return { source: decodeHtmlSource(bytes).text, warnings,
      poses: Array.from(window.document.images, img => [img.style.translate, img.style.width]) }
  } finally { window.close() }
}

it('does not guess a dynamic image path from two identical assets', async () => {
  const model = await sample(`<main></main><script>
    document.querySelector("main").innerHTML='<img src="../图/地图.svg"><img src="../图/备用.svg">'
  </script>`, { '图/备用.svg': svg('red') })
  card(model).authoring!.records = {
    map: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'main', index: 0 }, { tag: 'img', index: 0 }],
      baseline: 'cw-resource:' + resourceContentSha256(raw(model, map)) }, overrides: { geometry: { translateY: -8 } } },
  }
  const portable = await packProgramWithCanvas(model, 'card')
  expect(portable.notices.join('')).toContain('无法确认原路径')
  const source = strFromU8(unzipSync(portable.bytes)[entry])
  const url = readHtmlAuthoringRecords(source).map.binding.baseline
  expect(url).toMatch(/^data:image\//)
  const offline = await reexport(source, { '../图/地图.svg': svg('red'), '../图/备用.svg': svg('red') })
  expect(offline.warnings.join('')).toContain('「map」')
  expect(offline.poses).toEqual([['', ''], ['', '']])
  const page = await standaloneProgramHtml(model, 'card', async () => { throw new Error('No modules') })
  expect(readHtmlAuthoringRecords(page.html).map.binding.imageSource?.unresolved).toBe(true)
})

it('keeps the scoped pose of a cloned image through source and offline export without following a replacement', async () => {
  const model = await sample('<main id="scene"></main><div hidden><img src="../图/地图.svg"></div>' +
    '<aside><img src="../图/地图.svg"></aside><script>document.querySelector("main").append(document.querySelector("div img").cloneNode())</script>')
  card(model).authoring!.records = {
    map: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'main', index: 0, attributes: { id: 'scene' } }, { tag: 'img', index: 0 }],
      baseline: 'cw-resource:' + resourceContentSha256(raw(model, map)) }, overrides: { geometry: { translateY: -8, width: 132 } } },
  }
  const source = strFromU8(unzipSync((await packProgramWithCanvas(model, 'card')).bytes)[entry])
  const images = { '../图/地图.svg': svg('red'), '../图/备用.svg': svg('blue') }
  const original = await reexport(source, images)
  expect(original.warnings).toEqual([])
  expect(original.poses).toEqual([['calc(0px + 0px) calc(0px + -8px)', '132px'], ['', ''], ['', '']])
  const fromOffline = card(await sample(original.source))
  const binding = fromOffline.authoring!.records!.map.binding
  expect(binding.imageSource?.unresolved).toBeUndefined()
  expect(binding.baseline).toBe('cw-resource:' + resourceContentSha256(raw(model, map)))
  const changed = await reexport(source, { '../图/地图.svg': svg('blue') })
  expect(changed.warnings.join('')).toContain('「../图/地图.svg · map」内容已更换')
  expect(changed.poses).toEqual([['', ''], ['', ''], ['', '']])
  const swapped = source.replace('src="../图/地图.svg"', 'src="../图/备用.svg"')
  expect((await reexport(swapped, images)).poses).toEqual([['', ''], ['', ''], ['', '']])
  const aliased = await reexport(swapped, { ...images, '../图/备用.svg': svg('red') })
  expect(aliased.warnings.join('')).toContain('「../图/地图.svg · map」')
  expect(aliased.poses).toEqual([['', ''], ['', ''], ['', '']])
  for (const reopened of [card(await sample(swapped, { '图/备用.svg': svg('red') })),
    card(await sample(source, { [map]: svg('blue') }))]) {
    expect(reopened.authoring!.records!.map.overrides.geometry).toEqual({ translateY: -8, width: 132 })
    const html = patchHtmlAuthoringRecords((reopened.data as WebData).html, reopened.authoring!.records!)
    const { window } = new JSDOM(html, { runScripts: 'dangerously' })
    try {
      expect(window.document.querySelector('main img')!.getAttribute('style')).toBeNull()
    } finally { window.close() }
  }
})

it('reconnects a moved script-created image to its editable relative file in the portable source', async () => {
  const model = await sample('<main></main><script>document.querySelector("main").innerHTML=\'<img src="../图/地图.svg">\'</script>')
  const image = 'cw-resource:' + resourceContentSha256(raw(model, map))
  expect((card(model).data as WebData).html).toContain(image)
  card(model).authoring!.records = {
    map: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'main', index: 0 }, { tag: 'img', index: 0 }], baseline: image },
      overrides: { geometry: { translateY: -8 } } },
  }
  const source = strFromU8(unzipSync((await packProgramWithCanvas(model, 'card')).bytes)[entry])
  expect(source).not.toContain('id="cw-html-frame-bootstrap"')
  expect(source).not.toContain('cw-author-input-')
  expect(readHtmlAuthoringRecords(source).map).toMatchObject({ binding: { baseline: '../图/地图.svg' }, overrides: { geometry: { translateY: -8 } } })
  const page = await standaloneProgramHtml(model, 'card', async () => { throw new Error('No modules') })
  const inline = readHtmlAuthoringRecords(page.html).map.binding.baseline
  expect(inline).toMatch(/^data:image\/svg\+xml/)
  const { window } = new JSDOM(page.html, { runScripts: 'dangerously' })
  try {
    expect(window.document.images[0].getAttribute('src')).toBe(inline)
    expect(window.document.images[0].style.translate).toBe('calc(0px + 0px) calc(0px + -8px)')
  } finally { window.close() }
  expect(card(model).authoring!.records!.map.binding.baseline).toBe(image)
})

it('explains camera and bookmark omissions only for the authored features absent from portable source', async () => {
  const model = await sample()
  const author = card(model).authoring!
  author.programBookmarks = [{ id: 'intro', title: '讲解起点' }]
  const marks = await packProgramWithCanvas(model, 'card')
  expect(marks.notices.join('')).toMatch(/不含讲解书签.*GLX/)
  expect(marks.notices.join('')).not.toContain('镜头')
  expect(marks.notices.join('')).not.toContain('子对象')
  const child = model.project.instances.caption = { id: 'caption', definitionId: card(model).definitionId,
    data: { html: '<b>同页独立注释</b>' } }
  card(model).childIds = [child.id]
  author.programCameras = [{ id: 'overview', title: '路线全景', kind: 'overview', zoom: 1 }]
  const both = await packProgramWithCanvas(model, 'card')
  expect(both.notices.join('')).toContain('子对象')
  expect(both.notices.join('')).toMatch(/不含工作台镜头.*GLX.*离线网页.*不含讲解书签/)
  expect(strFromU8(unzipSync(both.bytes)[entry])).not.toMatch(/讲解起点|路线全景|同页独立注释/)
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

it('exports inline SVG and Canvas positions as editable CSS without injecting an image source or runtime', async () => {
  const markup = '<svg id="seat"><text>窗边读席</text></svg><canvas id="lamp" aria-label="灯下单座">灯</canvas>' +
    '<script src="vote.js"></script>'
  const model = await sample(markup)
  card(model).authoring!.records = {
    window: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'svg', attributes: { id: 'seat' }, index: 0 }], baseline: '' },
      overrides: { geometry: { translateX: 20 } } },
    light: { kind: 'image', binding: { kind: 'dom', path: [{ tag: 'canvas', attributes: { id: 'lamp' }, index: 1 }], baseline: '' },
      overrides: { geometry: { translateX: -16 } } },
  }
  const next = apply(model, await planProgramMemberEdit(model, 'card', { 'vote.js': vote(2) }, prepareEmbeddedProgramFiles))
  const pack = await packProgramWithCanvas(next, 'card')
  expect(pack.notices).toEqual([])
  expect(strFromU8(unzipSync(pack.bytes)['路线.html'])).toBe(markup.replace('id="seat"', 'id="seat" style="translate: 20px 0px;"')
    .replace('aria-label="灯下单座"', 'aria-label="灯下单座" style="translate: -16px 0px;"'))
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

it('hands off a changed ES module and extra style before two linked stylesheets, then rebuilds the same revision on the next CSS edit', async () => {
  const entryHtml = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="site.css">' +
    '<link rel="stylesheet" href="print.css" media="print"></head><body><p>路线</p><script type="module" src="app.js"></script></body></html>'
  const module = 'export const limit=12', next = 'export const limit=9'
  const model = await sample(entryHtml, { '活动/print.css': 'p{color:black}', '活动/app.js': 'import {limit} from "../data/cap.js";document.querySelector("p").textContent=limit',
    'data/cap.js': '\uFEFF' + module })
  const key = '../data/cap.js'
  expect((card(model).data as WebData).modules?.[key]).toBe(module)
  const styled = apply(model, { edits: [{ type: 'data.set', instanceId: 'card', path: ['css'], value: 'p{color:green;letter-spacing:3px}' }] })
  const styledHtml = strFromU8(unzipSync((await packProgramWithCanvas(styled, 'card')).bytes)[entry])
  expect(styledHtml).toContain('<style>p{color:green;letter-spacing:3px}</style><link')
  const edited = apply(styled, { edits: [{ type: 'data.set', instanceId: 'card', path: ['modules', key], value: next }] })
  const editableFile = componentProjectFiles(edited.project, edited.resources).find(file => file.programMember?.path === 'data/cap.js')
  expect(editableFile?.content).toBe(next)
  expect(Buffer.from(unzipSync((await packProgramWithCanvas(edited, 'card')).bytes)['data/cap.js']).toString()).toBe('\uFEFF' + next)
  const result = apply(edited, await planProgramMemberEdit(edited, 'card', { '活动/site.css': 'p{color:purple}' }, prepareEmbeddedProgramFiles))
  expect((card(result).data as WebData).modules?.[key]).toBe(next)
  expect((card(result).data as WebData).html).toContain('color:purple')
  const files = unzipSync((await packProgramWithCanvas(result, 'card')).bytes)
  expect(strFromU8(files['活动/site.css'])).toBe('p{color:purple}')
  expect(strFromU8(files['活动/print.css'])).toBe('p{color:black}')
  expect(strFromU8(files[entry])).toBe(styledHtml)
})

it('keeps a styled run inside a mixed caption when a colleague changes the standalone script', async () => {
  const markup = '<h1>报名<strong>人数</strong>待定</h1><img src="../图/地图.svg"><script src="vote.js"></script>'
  const model = await sample(markup)
  const spot: ComponentAuthorSpot = { id: 'i', mountGeneration: 1, instanceId: 'card', authorKey: 'intro', kind: 'text',
    bindingStatus: 'bound', initialValue: '报名', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0 }], baseline: '报名' },
    sourceRegion: { kind: 'data', path: ['html'], start: 4, end: 6, encoding: 'html-text' },
    localBounds: { width: 28, height: 16, transform: [1, 0, 0, 1, 0, 0] } }
  const styled = apply(model, { edits: authorSpotStyleEdits(model.project, spot, { color: 'green' }) })
  const result = apply(styled, await planProgramMemberEdit(styled, 'card', { [code]: vote(8) }, prepareEmbeddedProgramFiles))
  const files = unzipSync((await packProgramWithCanvas(result, 'card')).bytes)
  expect(strFromU8(files[entry])).toContain('style="color: green;">报名</span><strong>人数</strong>待定')
  expect(strFromU8(files[code])).toContain('finish=8')
})

it('returns local styles, classic scripts and asset-bearing modules to their actual files after edits in the page and module views', async () => {
  const markup = '<link rel="stylesheet" href="site.css?v=4"><h1>夜航</h1><script src="vote.js"></script><script type="module" src="app.js"></script>'
  const css = "h1 { color: teal; background-image:url('../图/地图.svg') }"
  const script = "const cover=new URL('../图/地图.svg', import.meta.url);export const seats=4"
  const model = await sample(markup, { '活动/app.js': script, '活动/site.css': css })
  const data = card(model).data as WebData
  expect(data.modules?.['app.js']).toContain('cw-resource:')
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['html'], value: data.html.replace('夜航', '启程').replace('teal', 'orange').replace('finish=3', 'finish=8') },
    { type: 'data.set', instanceId: 'card', path: ['modules', 'app.js'], value: data.modules!['app.js'].replace('seats=4', 'seats=5') },
  ] })
  const exported = unzipSync((await packProgramWithCanvas(edited, 'card')).bytes)
  expect(strFromU8(exported[entry])).toBe(markup.replace('夜航', '启程'))
  expect(strFromU8(exported['活动/site.css'])).toBe(css.replace('teal', 'orange'))
  expect(strFromU8(exported['活动/app.js'])).toBe(script.replace('seats=4', 'seats=5'))
  expect(Buffer.from(exported[code]).toString()).toBe('\uFEFF' + vote(8))
  const next = apply(edited, await planProgramMemberEdit(edited, 'card', { [map]: svg('blue') }, prepareEmbeddedProgramFiles))
  const refreshed = card(next).data as WebData, asset = 'cw-resource:' + resourceContentSha256(raw(next, map))
  expect(refreshed.html).toContain('orange')
  expect(refreshed.html).toContain('finish=8')
  expect(refreshed.html).toContain(asset)
  expect(refreshed.modules!['app.js']).toContain(asset)
  expect(refreshed.modules!['app.js']).toContain('seats=5')
})

it('keeps inherited author records editable after changing an unrelated caption on a previously exported page', async () => {
  const original = patchHtmlAuthoringRecords('<!doctype html><html><head></head><body>' + html + '<p>北岸</p></body></html>', {
    headline: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'h1', index: 0, attributes: { id: 'title' } }], baseline: '路线投票' },
      overrides: { text: '东线', geometry: { translateX: 15 } } },
  })
  const model = await sample(original)
  const data = card(model).data as WebData
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['html'], value: data.html.replace('北岸', '南岸') },
  ] })
  const next = apply(edited, await planProgramMemberEdit(edited, 'card', { [code]: vote(9) }, prepareEmbeddedProgramFiles))
  const markup = programMemberText(entry, raw(next, entry))!
  expect(markup).toContain('<p>南岸</p>')
  expect(readHtmlAuthoringRecords(markup)).toEqual(readHtmlAuthoringRecords(original))
  expect(card(next).authoring?.records?.headline.overrides.text).toBe('东线')
  expect((card(next).data as WebData).html).toContain('finish=9')
})

it('projects a local class and style onto only the chosen caption without expanding the shared CSS', async () => {
  const markup = '<link rel="stylesheet" href="site.css"><p class="open">余位</p><p class="open">余位</p>' + html
  const model = await sample(markup, { '活动/site.css': '@import "./badge.css";', '活动/badge.css': '.open { color: teal }' })
  const data = card(model).data as WebData
  const focus = '<p class="open focus" style="font-weight: bold;">余位</p>'
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['html'], value: data.html.replace('<p class="open">余位</p>', focus).replace('finish=3', 'finish=4') },
  ] })
  const next = apply(edited, await planProgramMemberEdit(edited, 'card', { '活动/badge.css': '.open { color: red }' }, prepareEmbeddedProgramFiles))
  const exported = unzipSync((await packProgramWithCanvas(next, 'card')).bytes)
  expect(strFromU8(exported[entry])).toContain(focus + '<p class="open">余位</p>')
  expect(strFromU8(exported['活动/site.css'])).toBe('@import "./badge.css";')
  expect(strFromU8(exported['活动/badge.css'])).toContain('red')
  expect(strFromU8(exported[code])).toContain('finish=4')
})

it('refuses to silently change both copies of a shared script after just one inlined copy was edited', async () => {
  const model = await sample('<script src="vote.js"></script>' + html)
  const data = card(model).data as WebData
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['html'], value: data.html.replace('finish=3', 'finish=4') },
  ] })
  await expect(packProgramWithCanvas(edited, 'card')).rejects.toThrow('活动/vote.js')
  await expect(planProgramMemberEdit(edited, 'card', { [map]: svg('blue') }, prepareEmbeddedProgramFiles)).rejects.toThrow('活动/vote.js')
})

it('returns a changed nested module to source with both document-relative fetch and module-relative data URLs', async () => {
  const script = [
    `const schedule=await fetch('./schedule.json').then(r=>r.json())`,
    `const group=await fetch(new URL('./party.json',import.meta.url)).then(r=>r.json())`,
    `document.querySelector('p').textContent = schedule.free > group.size ? '上船' : '等下一班'`,
  ].join('\n')
  const model = await sample('<p>核算中</p><script type="module" src="js/main.js"></script>', {
    '活动/js/main.js': script, '活动/js/party.json': '{"size":3}', '活动/schedule.json': '{"free":2}',
  })
  const data = card(model).data as WebData
  const active = data.modules!['js/main.js']
  expect(active.match(/cw-resource:/g)).toHaveLength(2)
  expect(collectWebNetworkResourceFacts(data)).toEqual([])
  expect(collectWebNetworkResourceFacts({ ...data, resourceBindings: {} })).toContainEqual({ usage: '程序网络调用', source: 'modules' })
  expect(collectWebNetworkResourceFacts({ html: '', modules: { 'app.js': 'fetch(new URL("https://data.example/a", import.meta.url).href)' } }))
    .toEqual([{ url: 'https://data.example/a', usage: '程序网络调用', source: 'modules' }])
  const edited = apply(model, { edits: [
    { type: 'data.set', instanceId: 'card', path: ['modules', 'js/main.js'], value: active.replace('free >', 'free >=') },
  ] })
  const updated = apply(edited, await planProgramMemberEdit(edited, 'card', { 'schedule.json': '{"free":3}' }, prepareEmbeddedProgramFiles))
  const exported = unzipSync((await packProgramWithCanvas(updated, 'card')).bytes)
  expect(strFromU8(exported['js/main.js'])).toBe(script.replace('free >', 'free >='))
  expect(strFromU8(exported['schedule.json'])).toBe('{"free":3}')
  expect(strFromU8(exported['js/party.json'])).toBe('{"size":3}')
})

it('takes current author HTML without an imported folder, materializing bound media and a dynamic scoped edit', async () => {
  const model = await sample()
  const page = card(model), data = page.data as WebData
  const reference = Object.keys(data.resourceBindings!)[0]
  const image = 'data:image/svg+xml;base64,' + Buffer.from(raw(model, map)).toString('base64')
  delete page.authoring!.programOriginal
  data.html += '<section id="cards"></section><script type="module" src="./js/program.js"></script>'
  data.css = '.hero { background-image:url("' + reference + '") }'
  data.modules = { 'js/program.js': 'const pic = "' + reference + '";' }
  page.authoring!.records = {
    label: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'button', index: 1 }], baseline: '夜读' },
      scope: { 'dom:0:data-id': 'late' }, overrides: { text: '赴约' } },
  }
  const exported = unzipSync((await packProgramWithCanvas(model, 'card')).bytes)
  const source = strFromU8(exported['index.html'])
  expect(source).toContain('src="' + image + '"')
  expect(source).toContain('url("' + image + '")')
  expect(source).not.toContain('data-component-resource-bindings=')
  expect(strFromU8(exported['js/program.js'])).toContain(image)
  expect(readHtmlAuthoringRecords(source).label).toMatchObject({ scope: { 'dom:0:data-id': 'late' }, overrides: { text: '赴约' } })
  expect(data.html).toContain(reference)
  await expect(packProgramOriginal(model, 'card')).rejects.toThrow('未保留采用时的原文件')
})

it('reopens UTF-8 from a legacy current page and returns its captured classic scripts as editable files', async () => {
  const model = await sample('<meta charset="utf-8"><script src="vote.js"></script><script defer src="next.js"></script><p>夜读会</p>', {
    [code]: 'window.saved="</script>";', '活动/next.js': 'window.ready=document.body !== null;',
  })
  const instance = card(model), data = instance.data as WebData
  delete instance.authoring!.programOriginal
  data.html = data.html.replace('utf-8', 'gbk')
  const exported = unzipSync((await packProgramWithCanvas(model, 'card')).bytes)
  const { text } = decodeHtmlSource(exported['index.html'])
  expect(text).toContain('夜读会')
  expect(text).not.toMatch(/data-guoling-classic-source|data-cw-defer/)
  expect(text).toContain('<script src="classic-1.js"></script>')
  expect(text).toContain('<script defer="" src="classic-2.js"></script>')
  expect(strFromU8(exported['classic-1.js'])).toBe('window.saved="</script>";')
  expect(strFromU8(exported['classic-2.js'])).toBe('window.ready=document.body !== null;')
})

it('keeps two local titles over one directory, leaves paste independent and follows the surviving view', async () => {
  const title = '<h1 id="a">原名</h1>', other = '<h1 id="b">原名</h1>', script = '<img src="../图/地图.svg"><script src="vote.js"></script>'
  let model = await sample(title + other + script)
  const surfaceId = model.project.rootIds[0]
  const share = planProgramView({ ...model, surfaceId }, 'card')
  model = apply(model, share)
  const paste = prepareCourseObjectPaste({ documentId: 'doc', ...model, roots: [share.instanceId] },
    { capturedTarget: { documentId: 'doc', ...model, surfaceId }, container: { kind: 'surface', surfaceId }, index: 2 })
  model = apply(model, paste)
  const markup = (id: string) => (model.project.instances[id].data as WebData).html
  for (const [id, name] of [['card', '甲处'], [share.instanceId, '乙处']]) {
    const start = markup(id).indexOf('原名')
    model = apply(model, { edits: authorSpotEdits(model.project, { kind: 'text', instanceId: id, initialValue: '原名',
      sourceRegion: { kind: 'data', path: ['html'], start, end: start + 2, encoding: 'html-text' } }, name, model.resources) })
  }
  await expect(planProgramMemberEdit(model, 'card', { [entry]: other + title + script }, prepareEmbeddedProgramFiles)).rejects.toThrow('无法合并')
  model = apply(model, await planProgramMemberEdit(model, share.instanceId, { [code]: vote(5) }, prepareEmbeddedProgramFiles))
  expect(markup('card')).toContain('甲处')
  expect(markup(share.instanceId)).toContain('乙处')
  for (const id of ['card', share.instanceId]) expect(markup(id)).toContain('finish=5')
  expect(markup(paste.rootIds[0])).toContain('finish=3')
  model = apply(model, { edits: courseObjectRemovalEdits(model.project, ['card']) })
  model = apply(model, await planProgramMemberEdit(model, share.instanceId, { [code]: vote(7) }, prepareEmbeddedProgramFiles))
  expect(markup(share.instanceId)).toContain('乙处')
  const zip = unzipSync((await packProgramOriginal(model, share.instanceId)).bytes)
  expect(strFromU8(zip[entry])).toBe(title + other + script)
  expect(strFromU8(zip[code])).toContain('finish=7')
  expect(markup(paste.rootIds[0])).toContain('finish=3')
})
