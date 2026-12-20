import { setRootContainers, appendRootContainers } from '../helpers/glxWorkFixture'
import { afterEach, expect, it, vi } from 'vitest'
import { strFromU8, strToU8, unzipSync } from 'fflate'
import { createBlankCourseProjectV10 } from '../../src/core/course/createCourseProjectV10'
import { createTextComponentData } from '../../src/components/text/data'
import { HTML_PROGRAM_DEFINITION, WEB_DEFINITION } from '../../src/components/web/data'
import type { CompiledCoursePlayback } from '../../src/core/publish/componentPlatform/compiledContract'
import { restoreSerializedResourcePool } from '../../src/shared/serializedResourcePool'
import { courseDeliverySnapshot } from '../../src/renderer/app/courseDeliverySnapshot'
import { buildComponentDelivery, componentDeliveryPrograms } from '../../src/renderer/export/componentPlatform/delivery'
import { buildDocumentExport } from '../../src/renderer/workbench/delivery/buildDocumentExport'
import { registerBundledFontEmbedPreparer, registerBundledFontEmbedSource, collectBundledFontFamiliesInUse } from '../../src/renderer/export/bundledFontEmbedding'
import { resolveEmbeddableBundledFonts } from '../../src/renderer/export/bundledFontEmbedSourceNode'
import { installFetchBundledFontEmbedSource } from '../../src/renderer/export/bundledFontEmbedSourceFetch'
import { executeDocumentDeliveryTool } from '../../src/core/tools/DocumentDeliveryTools'
import type { DocumentSnapshot } from '../../src/shared/workbench/document'
import type { ComponentCompilePort } from '../../src/renderer/export/componentPlatform/buildHtml'
import { createElement } from 'react'
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { CourseExportSettingsDialog } from '../../src/renderer/app/CourseExportSettingsDialog'
import { useCourseDelivery, type CourseDeliveryPorts } from '../../src/renderer/app/useCourseDelivery'

vi.mock('../../src/renderer/export/loadCompiledPlayerBundle', () => ({ loadCompiledPlayerBundle: () => 'var CompiledCoursePlayer={};' }))
vi.mock('../../src/renderer/export/loadPlayerBundle', () => ({ loadPlayerBundle: () => 'var CoursewarePlayer={};' }))
const compile: ComponentCompilePort = async () => { throw new Error('No custom source in this sample') }
afterEach(() => { registerBundledFontEmbedSource(null); registerBundledFontEmbedPreparer(null) })

function sample() {
  const project = createBlankCourseProjectV10('格式输出')
  project.global.overlay = []; project.instances = {}; project.definitions = {
    text: { id: 'text', role: 'content', implementation: { kind: 'builtin', key: 'guoling.text' } },
  }
  setRootContainers(project, ['a', 'b', 'c'].map(id => ({ id, title: id, kind: 'slide' as const, childIds: ['text-' + id], designSize: { width: 1000, height: 700 } })))
  for (const id of ['a', 'b', 'c']) {
    const data = createTextComponentData(`page-${id}`); data.appearance.fontFamily = 'Noto Sans SC'
    project.instances['text-' + id] = { id: 'text-' + id, definitionId: 'text', data: JSON.parse(JSON.stringify(data)), frame: { width: 300, height: 80, transform: [1, 0, 0, 1, 20, 20] } }
  }
  const snapshot: DocumentSnapshot = { documentId: 'delivery', epoch: 'epoch', revision: project.revision, model: { kind: 'course-v10', project, resources: { assets: {}, components: {} } },
    binding: { kind: 'untitled', suggestedName: '格式输出.h5lesson' }, dirty: false, saving: false, recoverable: true, undoDepth: 0, redoDepth: 0 }
  return { project, snapshot }
}

function webDelivery() {
  const { snapshot, project } = sample()
  if (snapshot.model.kind !== 'course-v10') throw new Error('course')
  project.definitions[WEB_DEFINITION.id] = WEB_DEFINITION
  project.definitions[HTML_PROGRAM_DEFINITION.id] = HTML_PROGRAM_DEFINITION
  project.assets = {
    map: { id: 'map', path: 'assets/map.svg', mimeType: 'image/svg+xml' },
    original: { id: 'original', path: 'originals/vote.html', programFileVersion: 'one' },
    book: { id: 'book', path: 'workbooks/report.xlsx', workbookVersion: 'v1' },
    notice: { id: 'notice', path: 'office/notice.docx', officeVersion: 'v1' },
    poster: { id: 'poster', path: 'designs/poster.json', designVersion: 'v1' },
  }
  const bytes = (text: string) => new TextEncoder().encode(text)
  snapshot.model.resources.assets = { map: bytes('<svg xmlns="http://www.w3.org/2000/svg"><title>路线图</title></svg>'),
    original: bytes('采用前的文件夹内容'), book: bytes('完整工作簿'), notice: bytes('通知原件'), poster: bytes('海报原件') }
  const card = { definitionId: WEB_DEFINITION.id, data: { html: '<p>页面旁注</p>' } }
  const sheet = { assetId: 'book', sheet: '报名', range: 'A1:B2' }
  project.instances.word = { ...card, id: 'word', authoring: { officeView: { assetId: 'notice', format: 'docx' } } }
  project.instances.table = { ...card, id: 'table', authoring: { workbook: sheet } }
  project.instances.poster = { ...card, id: 'poster', authoring: { designView: { assetId: 'poster' } } }
  project.instances.note = { ...card, id: 'note' }
  project.instances.trial = { ...card, id: 'trial', name: '人数试算', data: { html: '<button>试算是否成行</button>' },
    authoring: { workbookProgram: { ...sheet, input: 'A1', read: ['B1'], values: JSON.stringify({
      name: '报名', input: 'A1', original: 1, minimum: 1, maximum: 2, cells: { B1: 45 }, columns: { B2: ['暂缓', '成行'] },
    }) } } }
  project.instances.a.childIds!.push('word')
  project.instances.b.childIds!.push('trial', 'table', 'note')
  project.instances.c.childIds!.push('poster')
  project.instances.vote = { id: 'vote', name: '路线.html', definitionId: HTML_PROGRAM_DEFINITION.id,
    frame: { width: 600, height: 350, transform: [1, 0, 0, 1, 50, 40] },
    data: { html: '<main><button>投票</button><img src="cw-resource:map"></main>', resourceBindings: { 'cw-resource:map': 'map' } },
    authoring: { programLink: { path: '目录/路线.html', mode: 'manual', version: 'one', adopted: 'one', paths: ['目录/地图.svg'] },
      programOriginal: { entry: '路线.html', version: 'one', files: [{ path: '路线.html', assetId: 'original' }] },
      records: { title: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'button', index: 0 }], baseline: '投票' },
        overrides: { text: '选出你的路线' } } } } }
  appendRootContainers(project, { id: 'd', kind: 'slide', title: '路线投票', childIds: ['vote'] })
  return { project, snapshot }
}

it('names the owning page of each ambiguous web dependency without changing the export or location', async () => {
  const { project, snapshot } = webDelivery()
  for (const id of ['trial', 'vote']) {
    const instance = project.instances[id]
    instance.name = '现场说明'
    instance.data = { html: '<main></main><script>document.querySelector("main").innerHTML = window.copy</script>' }
    delete instance.authoring
    instance.definitionId = HTML_PROGRAM_DEFINITION.id
  }
  const { report, artifacts } = await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'single-html', { compile })
  expect(artifacts[0].html).toContain('window.copy')
  expect(report.summary.canExport).toBe(true)
  const issues = report.items.filter(item => item.code === 'network-dependency')
  expect(issues).toHaveLength(2)
  for (const [id, page, label] of [['trial', 'b', '第 2 页 · b'], ['vote', 'd', '第 4 页 · 路线投票']]) {
    const item = issues.find(row => row.instanceId === id)
    expect(item).toMatchObject({ surfaceId: page, severity: 'warning' })
    expect(item?.message).toContain(label + ' · 现场说明')
    expect(item?.message).toContain('动态 HTML')
  }
})

function documentProgram(script = '') {
  const { project, snapshot } = sample()
  project.definitions = { app: { id: 'app', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' } } }
  project.instances = { app: { id: 'app', definitionId: 'app', data: {
    html: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><h1>未存标题</h1><script>' + script + '</script></body></html>',
  } } }
  project.rootIds = ['app']
  project.entry = { rootInstanceId: 'app' }
  snapshot.dirty = true
  return { project, snapshot }
}

it('exports the whole native document with its viewport and current edits from the regular HTML and ZIP commands', async () => {
  const { snapshot } = documentProgram('document.querySelector("h1").onclick=()=>document.body.classList.toggle("open")')
  const delivery = courseDeliverySnapshot(snapshot)!
  const html = (await buildComponentDelivery(delivery, 'single-html', { compile })).artifacts[0].html!
  const zip = (await buildComponentDelivery(delivery, 'web-package', { compile })).artifacts[0].bytes!
  for (const text of [html, strFromU8(unzipSync(zip)['index.html'])]) {
    const reader = new DOMParser().parseFromString(text, 'text/html')
    expect(reader.querySelector('h1')?.textContent).toBe('未存标题')
    expect(reader.querySelector('meta[name=viewport]')?.getAttribute('content')).toBe('width=device-width')
    expect(reader.querySelector('script')?.textContent).toContain('classList.toggle')
    expect(reader.getElementById('course-data')).toBeNull()
  }
})

it('ships the active page with its font files and licence without adding the course player', async () => {
  registerBundledFontEmbedSource(resolveEmbeddableBundledFonts)
  const { project, snapshot } = documentProgram()
  const app = project.instances.app!
  app.data = { html: '<!DOCTYPE html><HTML><HEAD><meta charset="utf-8"><title>周末夜读</title>' +
    '<style>body{font:16px/1.6 "Noto Sans SC",sans-serif}</style></HEAD>' +
    '<body><h1>手改</h1><script>window.seats=7</script></body></HTML>' }
  const delivery = courseDeliverySnapshot(snapshot)!
  const single = (await buildComponentDelivery(delivery, 'single-html', { compile })).artifacts[0].html!
  const files = unzipSync((await buildComponentDelivery(delivery, 'web-package', { compile })).artifacts[0].bytes!)
  const entry = strFromU8(files['index.html'])
  for (const text of [single, entry]) {
    expect(text.trimStart()).toMatch(/^<!DOCTYPE html>/)
    expect(text).toContain('<title>周末夜读</title>')
    expect(text).toContain('<h1>手改</h1><script>window.seats=7</script>')
    expect(text).toContain('@font-face')
    expect(text).not.toContain('id="course-data"')
    expect(text.indexOf('<meta charset')).toBeLessThan(text.indexOf('@font-face'))
  }
  expect(single).toContain('data:font/woff2;base64,')
  expect(single).toContain('SIL OPEN FONT LICENSE')
  expect(entry).not.toContain('data:font/woff2')
  const faces = Object.keys(files).filter(name => name.endsWith('.woff2'))
  expect(faces.length).toBeGreaterThan(0)
  for (const face of faces) expect(entry).toContain(face)
  expect(strFromU8(files['THIRD_PARTY_NOTICES.md'])).toContain('SIL OPEN FONT LICENSE')
})

it('keeps a native package responsive with bound media beside the page and script reads inline', async () => {
  const { project, snapshot } = documentProgram()
  if (snapshot.model.kind !== 'course-v10') throw new Error('course')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>集合点</title></svg>'
  project.assets.pin = { id: 'pin', path: 'images/pin.svg', mimeType: 'image/svg+xml' }
  snapshot.model.resources.assets.pin = strToU8(svg)
  project.instances.app!.data = { resourceBindings: { 'cw-resource:pin': 'pin' },
    html: '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body>' +
      '<img src="cw-resource:pin"><img src="cw-resource:pin#here"><script>fetch("cw-resource:pin")</script></body></html>' }
  const delivery = courseDeliverySnapshot(snapshot)!
  const files = unzipSync((await buildComponentDelivery(delivery, 'web-package', { compile })).artifacts[0]!.bytes!)
  const page = new DOMParser().parseFromString(strFromU8(files['index.html']!), 'text/html')
  expect(page.getElementById('course-data')).toBeNull()
  expect(page.querySelector('meta[name=viewport]')?.getAttribute('content')).toBe('width=device-width')
  const path = page.images[0]!.getAttribute('src')!
  expect(path).toMatch(/^assets\/[^/]+\.svg$/)
  expect(page.images[1]!.getAttribute('src')).toBe(path + '#here')
  expect(strFromU8(files[path]!)).toBe(svg)
  expect(Object.keys(files).sort()).toEqual([path, 'index.html'])
  expect(page.querySelector('script')!.textContent).toContain('fetch("data:image/svg+xml;base64,')
  const single = (await buildComponentDelivery(delivery, 'single-html', { compile })).artifacts[0]!.html!
  expect(single).toContain('<img src="data:image/svg+xml;base64,')
})

it('delivers a single full-page program in its own viewport but keeps an authored slide placement', async () => {
  const { project, snapshot } = documentProgram()
  setRootContainers(project, [{ id: 'screen', kind: 'slide', title: '整页', childIds: ['app'], designSize: { width: 720, height: 540 } }])
  const app = project.instances.app!
  app.frame = { width: 720, height: 540, transform: [1, 0, 0, 1, 0, 0] }
  const html = async () => (await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'single-html', { compile })).artifacts[0].html!
  expect(await html()).not.toContain('id="course-data"')
  app.frame.transform[4] = 12
  expect(playback(await html()).course.entry?.rootInstanceId).toBe('screen')
  app.frame.transform[4] = 0
  project.instances.screen!.container!.background = { color: '#cbaabc' }
  expect(playback(await html()).course.entry?.rootInstanceId).toBe('screen')
})

it('packs the loaded module and hand edit into one normal offline page without asking for a web server', async () => {
  const { project, snapshot } = documentProgram()
  const app = project.instances.app!
  app.data = { html: '\uFEFF<!doctype html><html><head><title>晚场</title></head><body><h1>手改标题</h1>' +
    '<script type="module" src="./assets/check.js"></script></body></html>',
    modules: { 'assets/check.js': 'document.title+=" · 已载入"' } }
  const result = await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'single-html', {
    compile: async source => ({ status: 'ready', source, cacheHit: false, durationMs: 0,
      artifact: { format: 'esm', code: '', css: '', diagnostics: [], modules: Object.fromEntries(
        Object.entries(source.files).map(([path, code]) => [path, { code, imports: [] }])) } }),
  })
  const reader = new DOMParser().parseFromString(result.artifacts[0].html!.replace(/^\uFEFF/, ''), 'text/html')
  expect(reader.compatMode).toBe('CSS1Compat')
  expect(reader.querySelector('h1')?.textContent).toBe('手改标题')
  expect(reader.getElementById('course-data')).toBeNull()
  expect(reader.querySelector('script[src]')).toBeNull()
  expect([...reader.scripts].some(s => s.textContent?.includes('已载入'))).toBe(true)
  expect(JSON.stringify(result.report)).not.toContain('本地网页服务')
})

it.each(['camera', 'progress', 'navigation'])('keeps the host of a single program that depends on %s', async feature => {
  const { project, snapshot } = documentProgram(feature === 'camera' ? ''
    : feature === 'progress' ? 'window.courseProgressReady.then(port => port.read())'
      : 'window.courseNavigationReady.then(nav => nav.next())')
  if (feature === 'camera') project.instances.app.authoring = {
    programCameras: [{ id: 'zoom', title: '局部', kind: 'fixed', zoom: 2, x: 0.2, y: 0.3 }],
  }
  const html = (await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'single-html', { compile })).artifacts[0].html!
  expect(playback(html).course.entry?.rootInstanceId).toBe('app')
})

function playback(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const pool = doc.getElementById('course-resource-pool')?.textContent
  return restoreSerializedResourcePool(JSON.parse(doc.getElementById('course-data')!.textContent!), pool ? JSON.parse(pool) : undefined) as CompiledCoursePlayback
}

it('selects a single web program in export settings, keeping its author edits and image for HTML and ZIP', async () => {
  const { project, snapshot } = webDelivery(), programs = componentDeliveryPrograms(project)
  expect(programs).toEqual([{ id: 'trial', name: '第 2 页 · b · 人数试算' }, { id: 'vote', name: '第 4 页 · 路线投票 · 路线.html' }])
  const confirm = vi.fn()
  const dialog = render(createElement(CourseExportSettingsDialog, { programs, pages: [], onConfirm: confirm, onCancel: vi.fn() }))
  for (const format of ['single-html', 'web-package'] as const) {
    fireEvent.change(dialog.getByLabelText('导出格式'), { target: { value: format } })
    const vote = dialog.getByRole('option', { name: /路线投票/ }) as HTMLOptionElement
    fireEvent.change(dialog.getByLabelText('网页程序'), { target: { value: vote.value } })
    fireEvent.click(dialog.getByRole('button', { name: '导出' }))
    expect(confirm).toHaveBeenLastCalledWith(format, { programId: 'vote' })
    const output = await buildComponentDelivery(courseDeliverySnapshot(snapshot, confirm.mock.calls.at(-1)![1])!, format, { compile })
    const artifact = output.artifacts[0], files = artifact.bytes && unzipSync(artifact.bytes)
    const html = files ? strFromU8(files['index.html']) : artifact.html!
    const { course, webPrograms } = playback(html)
    expect(artifact.suggestedName).toBe(files ? '格式输出 · 路线-网页包.zip' : '格式输出 · 路线.html')
    expect(course.rootIds).toEqual(['vote'])
    expect(Object.keys(course.instances)).toEqual(['vote'])
    expect(Object.keys(webPrograms)).toEqual(['vote'])
    expect(course.instances.vote.frame).toBeUndefined()
    expect(course.instances.vote.authoring?.records?.title.overrides.text).toBe('选出你的路线')
    expect(Object.keys(course.assets)).toEqual(['map'])
    if (files) expect(strFromU8(files[course.assets.map.url!])).toContain('路线图')
    else expect(course.assets.map.url).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(html).not.toMatch(/目录\/路线|report.xlsx|programOriginal|programLink|页面旁注|试算是否成行/)
    delete project.instances.vote.authoring!.programLink
    delete project.instances.vote.authoring!.programOriginal
  }
  dialog.unmount()
  expect(project.instances.vote.frame?.width).toBe(600)
  const output = await buildComponentDelivery(courseDeliverySnapshot(snapshot, { programId: 'trial' })!, 'single-html', { compile })
  const trial = playback(output.artifacts[0].html!)
  expect(trial.course.rootIds).toEqual(['trial'])
  expect(trial.course.assets).toEqual({})
  expect(JSON.stringify(trial.webPrograms.trial)).toContain('暂缓')
  expect(JSON.stringify(trial)).not.toMatch(/投票|完整工作簿|workbookProgram|report.xlsx/)
})

it('rechecks the chosen program when exporting after the author changed its dependencies', async () => {
  const { project, snapshot } = webDelivery()
  const deliver = (programId: string) => buildComponentDelivery(courseDeliverySnapshot(snapshot, { programId })!, 'web-package', { compile })
  await expect(deliver('word')).rejects.toThrow('网页程序')
  project.instances.vote.stateBindings = { choice: 'tally' }
  expect(componentDeliveryPrograms(project).map(item => item.id)).toEqual(['trial'])
  await expect(deliver('vote')).rejects.toThrow('共享状态')
  delete project.instances.vote.stateBindings
  project.instances.vote.childIds = ['note']
  await expect(deliver('vote')).rejects.toThrow('子对象')
})

it('embeds actual bundled V10 font files and notices in single HTML and ZIP outputs', async () => {
  registerBundledFontEmbedSource(resolveEmbeddableBundledFonts)
  const { snapshot } = sample(), delivery = courseDeliverySnapshot(snapshot)!
  const html = (await buildComponentDelivery(delivery, 'single-html', { compile })).artifacts[0]!.html!
  expect(html).toContain('data:font/woff2;base64,')
  expect(html).toContain('SIL OPEN FONT LICENSE')
  const zip = unzipSync((await buildComponentDelivery(delivery, 'web-package', { compile })).artifacts[0]!.bytes!)
  const faces = Object.keys(zip).filter(name => name.startsWith('fonts/') && name.endsWith('.woff2'))
  expect(faces.length).toBeGreaterThan(0)
  for (const filename of faces) {
    expect(new TextDecoder().decode(zip[filename]!.subarray(0, 4))).toBe('wOF2')
    expect(strFromU8(zip['index.html']!)).toContain(filename)
  }
  expect(strFromU8(zip['THIRD_PARTY_NOTICES.md']!)).toContain('SIL OPEN FONT LICENSE')
  expect(collectBundledFontFamiliesInUse({ kind: 'flow', data: { inlines: [{ type: 'math' }] } })).toEqual(['Noto Sans SC', 'STIX Two Math'])
})

it('diagnoses the observed HTTP-200 HTML font response without embedding it or refusing the usable course', async () => {
  const font = resolveEmbeddableBundledFonts(['Noto Sans SC'])[0]!
  const bytes = new TextEncoder().encode('<!doctype html><html>错误地址返回首页</html>')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    installFetchBundledFontEmbedSource({ manifest: { families: [{ ...font, faces: font.faces.map(face => ({ ...face, url: './missing-font.woff2' })) }] },
      licenseTexts: { [font.license.noticePath]: font.licenseText }, fetchResource: async () => ({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer }) as Response })
    const output = await buildComponentDelivery(courseDeliverySnapshot(sample().snapshot)!, 'single-html', { compile })
    expect(output.artifacts[0]!.html).not.toContain('data:font/woff2')
    expect(output.report.items).toContainEqual(expect.objectContaining({ code: 'bundled-font-unavailable', severity: 'warning' }))
    expect(output.report.summary.canExport).toBe(true)
    expect(warning).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: expect.stringContaining('WOFF2') }))
  } finally { warning.mockRestore() }
})

it('carries an imported Web fragment CSS font declaration into the actual HTML and ZIP realm font carrier', async () => {
  registerBundledFontEmbedSource(resolveEmbeddableBundledFonts)
  const { snapshot } = sample()
  if (snapshot.model.kind !== 'course-v10') throw new Error('course')
  const project = snapshot.model.project
  project.definitions = { web: { id: 'web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' } } }
  project.instances = { web: { id: 'web', definitionId: 'web', data: { html: '<p>串联电路</p>' },
    style: { 'font-family': '"Noto Sans SC", sans-serif' }, frame: { width: 1280, height: 23, transform: [1, 0, 0, 1, 0, 0] } } }
  setRootContainers(project, [{ id: 'page', title: '导入正文', kind: 'slide', childIds: ['web'], designSize: { width: 1280, height: 720 } }])
  const output = await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'single-html', { compile })
  expect(output.artifacts[0]!.html).toContain('data:font/woff2;base64,')
  expect(output.artifacts[0]!.html).toContain('SIL OPEN FONT LICENSE')
  expect(output.report.items.filter(item => item.code === 'bundled-font-unavailable')).toEqual([])
  const singleDocument = new DOMParser().parseFromString(output.artifacts[0]!.html!, 'text/html')
  expect(singleDocument.getElementById('course-fonts')!.textContent).toContain('data:font/woff2;base64,')
  expect(output.artifacts[0]!.html).toContain('fontFaceCss:window.CoursewarePreparedFontFaceCss||')
  const packageOutput = await buildComponentDelivery(courseDeliverySnapshot(snapshot)!, 'web-package', { compile })
  const files = unzipSync(packageOutput.artifacts[0]!.bytes!), html = strFromU8(files['index.html']!)
  const packageDocument = new DOMParser().parseFromString(html, 'text/html'), transport = packageDocument.getElementById('course-fonts')!
  expect(transport.getAttribute('media')).toBeNull()
  expect(transport.textContent).toContain('fonts/')
  expect(transport.textContent).not.toContain('data:font/woff2;base64,')
  expect(html).toContain('fontFaceCss:window.CoursewarePreparedFontFaceCss||')
  expect(strFromU8(files['course-fonts.js']!)).toContain('data:font/woff2;base64,')
  expect(html).toContain('src="./course-fonts.js"')
  expect(Object.keys(files).some(name => name.startsWith('fonts/') && name.endsWith('.woff2'))).toBe(true)
  expect(transport.textContent).toContain('fonts/')
  expect(strFromU8(files['THIRD_PARTY_NOTICES.md']!)).toContain('SIL OPEN FONT LICENSE')
})

it('carries public ordered page choices through a captured Main request into actual PPTX XML and paper dimensions', async () => {
  const { snapshot } = sample(), options = { pageIds: ['c', 'a'], pageSize: 'letter' as const, orientation: 'landscape' as const }
  const service = { lookup: async () => null, export: vi.fn(async () => ({ status: 'generated' as const, documentId: 'delivery', epoch: 'epoch', format: 'pptx' as const, currentRevision: 0, warnings: [] })), save: vi.fn() }
  await executeDocumentDeliveryTool(service, { runId: 'run', operationId: 'op', requestDigest: 'digest', resolveHandle: async () => ({ documentId: 'delivery', epoch: 'epoch', revision: 0 }) },
    'document.export', { target: 'course', format: 'pptx', options })
  expect(service.export).toHaveBeenCalledWith(expect.objectContaining({ options }))
  const reply = await buildDocumentExport({ requestId: 'output', identity: { documentId: 'delivery', epoch: 'epoch', revision: 0, projectId: snapshot.model.kind === 'course-v10' ? snapshot.model.project.id : '' },
    format: 'pptx', snapshot, options }, undefined, compile, async () => {})
  expect(reply.status, reply.reason).toBe('generated')
  const zip = unzipSync(reply.files![0]!.bytes)
  expect(strFromU8(zip['ppt/slides/slide1.xml']!)).toContain('page-c')
  expect(strFromU8(zip['ppt/slides/slide2.xml']!)).toContain('page-a')
  expect(zip['ppt/slides/slide3.xml']).toBeUndefined()
  const presentation = new DOMParser().parseFromString(strFromU8(zip['ppt/presentation.xml']!), 'application/xml')
  expect(presentation.getElementsByTagName('p:sldSz')[0]!.getAttribute('cx')).toBe(String(11 * 914400))
  expect(presentation.getElementsByTagName('p:sldSz')[0]!.getAttribute('cy')).toBe(String(8.5 * 914400))
})

it('prints only selected Spatial cameras in captured order with requested paper', async () => {
  const { snapshot } = sample()
  if (snapshot.model.kind !== 'course-v10') throw new Error('course')
  appendRootContainers(snapshot.model.project, { id: 'space', kind: 'spatial', title: '空间', childIds: [], spatial: { home: { x: 0, y: 0, zoom: 1 }, frames: [
    { id: 'first', pose: { x: 0, y: 0, zoom: 1 } }, { id: 'second', pose: { x: 0, y: 0, zoom: 1 } },
  ] } })
  const calls: string[] = []
  const output = await buildComponentDelivery(courseDeliverySnapshot(snapshot, { pageIds: ['space:second', 'b', 'space:first'], pageSize: 'letter', orientation: 'landscape' })!, 'pdf', {
    compile, createCapture: async () => ({ async captureSurface(id, frame) { calls.push(`${id}/${frame ?? ''}`); return { dataUrl: 'data:image/png;base64,aW1hZ2U=', width: 1000, height: 700 } }, captureInstance: async () => undefined, dispose() {} }),
  })
  expect(calls).toEqual(['space/second', 'b/', 'space/first'])
  expect(output.artifacts[0]!.html).toContain('letter landscape')
  expect(new DOMParser().parseFromString(output.artifacts[0]!.html!, 'text/html').querySelectorAll('.page')).toHaveLength(3)
})

it('shows unmapped programs before static export and preserves choices across format-specific page lists', () => {
  const confirm = vi.fn()
  const pages = ['a', 'flow', 'c'].map(id => ({ id, surfaceId: id, title: id }))
  const dialog = render(createElement(CourseExportSettingsDialog, {
    pages, flowIds: ['flow'], nonPages: ['路线投票'], programs: [{ id: 'vote', name: '路线投票' }],
    onCancel: vi.fn(), onConfirm: confirm,
  }))
  const format = (value: string) => fireEvent.change(dialog.getByLabelText('导出格式'), { target: { value } })
  const output = () => fireEvent.click(dialog.getByRole('button', { name: '导出' }))
  expect(dialog.getByRole('status').textContent).toContain('路线投票')
  format('pptx')
  expect(dialog.getByRole('status').textContent).toContain('flow')
  expect(dialog.queryByLabelText('导出 flow')).toBeNull()
  fireEvent.click(dialog.getByLabelText('上移 c'))
  output()
  expect(confirm).toHaveBeenLastCalledWith('pptx', expect.objectContaining({ pageIds: ['c', 'a'] }))
  format('docx')
  expect(dialog.queryByLabelText('导出 a')).toBeNull()
  output()
  expect(confirm).toHaveBeenLastCalledWith('docx', expect.objectContaining({ pageIds: ['flow'] }))
  fireEvent.click(dialog.getByRole('button', { name: '单独导出互动网页' }))
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(dialog.getByLabelText('导出格式')).toHaveValue('single-html')
  expect(dialog.queryByRole('status')).toBeNull()
  output()
  expect(confirm).toHaveBeenLastCalledWith('single-html', { programId: 'vote' })
  format('pdf')
  output()
  expect(confirm).toHaveBeenLastCalledWith('pdf', expect.objectContaining({ pageIds: ['c', 'flow', 'a'] }))
  dialog.unmount()
})

it('confirms optional GUI settings into the drained snapshot and retains them through the existing output notice', async () => {
  const { snapshot } = sample(), delivery = courseDeliverySnapshot(snapshot)!, calls: string[] = [], saved: string[] = []
  const captureSnapshot = vi.fn(async () => delivery)
  const ports: CourseDeliveryPorts = { captureSnapshot, readCanonicalSnapshot: () => delivery, compileComponent: compile,
    runBusy: async work => work(), commitStatus: vi.fn(), reportError: vi.fn(), navigateFinding: vi.fn(),
    exportHtml: vi.fn(), exportWebPackage: vi.fn(), exportBinary: vi.fn(), exportPdf: async input => { saved.push(input.html); return { path: 'selected.pdf' } },
    createOutputCapture: async () => ({ async captureSurface(id) { calls.push(id); return { dataUrl: 'data:image/png;base64,aW1hZ2U=', width: 1000, height: 700 } }, captureInstance: async () => undefined, dispose() {} }),
  }
  const hook = renderHook(() => useCourseDelivery(ports, { documentTrigger: null, sidecarTrigger: null, componentPackagesTrigger: null }))
  act(() => hook.result.current.openExportSettings())
  expect(captureSnapshot).not.toHaveBeenCalled()
  const dialog = render(createElement(CourseExportSettingsDialog, { pages: hook.result.current.exportSettingsPages,
    onCancel: hook.result.current.closeExportSettings, onConfirm: hook.result.current.confirmExportSettings }))
  fireEvent.click(dialog.getByLabelText('导出 b'))
  fireEvent.click(dialog.getByLabelText('上移 c'))
  fireEvent.change(dialog.getByLabelText('导出纸型'), { target: { value: 'letter' } })
  fireEvent.change(dialog.getByLabelText('导出方向'), { target: { value: 'landscape' } })
  fireEvent.click(dialog.getByRole('button', { name: /^导出$/ }))
  await waitFor(() => expect(hook.result.current.exportPreflightReport).not.toBeNull())
  expect(captureSnapshot).toHaveBeenCalledTimes(1)
  expect(calls).toEqual(['c', 'a'])
  act(() => hook.result.current.continuePreflightExport())
  await waitFor(() => expect(saved).toHaveLength(1))
  expect(saved[0]).toContain('letter landscape')
  expect(calls).toEqual(['c', 'a'])
  dialog.unmount(); hook.unmount()
})
