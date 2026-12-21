// @vitest-environment node
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parse } from '@babel/parser'
import { traverseFast } from '@babel/types'
import { expect, it } from 'vitest'
import { publishedWebModuleDocumentPaths, webModuleCompilationInput, webModuleGraphForDocument } from '../../../src/shared/html/modules/moduleGraph'
import { locateJsxText, rememberJsxMap, type ViteJsxMaps } from '../../../src/shared/html/modules/viteJsxText'
import { instrumentVuePreview } from '../../../src/shared/html/modules/viteVueText'
import { atTextRevision } from '../../../src/shared/html/preview/authoringDom'
import { createAuthoringFrameGeometry } from '../../../src/shared/html/preview/authoringFrame'
import { componentAuthorRecordsSchema, htmlPreviewTargetReportSchema } from '../../../src/shared/html/preview/contracts'
import { htmlPreviewTargetReportSchema as hostTargetSchema } from '../../../src/shared/workbench/htmlPreview'

it('keeps HTML editing and preview free of legacy imports, including types and re-exports', () => {
  const forbidden = /(?:^|\/)(?:component-platform|componentPlatform|components|core\/(?:course|publish)|player)(?:\/|$)/
  const violations: string[] = []
  for (const dir of ['src/shared/html', 'src/renderer/documentFiles/html']) {
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const filename = path.join(dir, file)
      const tree = parse(readFileSync(filename, 'utf8'), { sourceType: 'module', plugins: filename.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'] })
      traverseFast(tree, node => {
        const ref = 'source' in node ? node.source
          : node.type === 'TSExternalModuleReference' ? node.expression
          : node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require' ? node.arguments[0] : null
        if (ref?.type === 'StringLiteral' && forbidden.test(path.posix.normalize(ref.value.replaceAll('\\', '/'))))
          violations.push(`${filename}:${node.loc?.start.line} → ${ref.value}`)
      })
    }
  }
  expect(violations).toEqual([])
})

it('uses original iframe slots and only loads that document’s import and worker closure', () => {
  const data = { html: `<script type="module" src="root.js"></script>
    <iframe sandbox srcdoc="ignored"></iframe>
    <iframe srcdoc="<script type='module' src='child.js'></script>"></iframe>` }
  expect(publishedWebModuleDocumentPaths(data)).toEqual(['1'])
  const { entries } = webModuleCompilationInput(data)!
  expect(entries).toEqual({ 0: 'root.js', '1:0': 'child.js' })
  const withStyle = { ...data, css: 'body { margin: 0 }' }
  expect(webModuleCompilationInput(withStyle)?.entries).toEqual(entries)
  const empty = { code: '', imports: [] }
  const graph = { entries, modules: {
    'root.js': empty,
    'child.js': { code: 'import "./lib.js"', imports: [{ path: 'lib.js', start: 7, end: 17 }] },
    'lib.js': { ...empty, moduleUrls: ['worker.js'] },
    'worker.js': empty, 'unused.js': empty,
  } }
  expect(Object.keys(webModuleGraphForDocument(graph)!.modules)).toEqual(['root.js'])
  const child = webModuleGraphForDocument(graph, '1')!
  expect(child.entries).toEqual({ '1:0': 'child.js' })
  expect(Object.keys(child.modules).sort()).toEqual(['child.js', 'lib.js', 'worker.js'])
})

it('maps JSX to the referenced declaration and instruments Vue host calls without changing the source', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'preview-map-'))
  const maps: ViteJsxMaps = new Map()
  const serve = (name: string, source: string, code: string, mappings: string) => {
    writeFileSync(path.join(root, name), source)
    const url = 'courseware-preview://test/' + name
    const map = { version: 3, mappings, sources: [name], sourcesContent: [source], names: [] }
    const body = Buffer.from(code + '\n//# sourceMappingURL=data:application/json;base64,' + Buffer.from(JSON.stringify(map)).toString('base64'))
    rememberJsxMap(maps, url, url, '/', body)
    return { url, body }
  }
  try {
    const source = "const other = '夏夜', title = '夏夜'\nconst view =\n<h1>{title}</h1>"
    const jsx = serve('title.tsx', source, 'jsx("h1",{children:title})', 'AAEA')
    const call = { url: jsx.url, line: 1, column: 1, child: 0, count: 1 }
    const hit = await locateJsxText(root, maps, { call, tag: 'h1', value: '夏夜' })
    expect(hit).toMatchObject({ name: 'title.tsx', from: source.lastIndexOf("'夏夜'"), expression: true })
    expect(await locateJsxText(root, maps, { call, tag: 'h1', value: '已修改' })).toBeNull()
    const vue = serve('title.vue', '<template>\n<h1>夏夜</h1>\n</template>',
      'function _sfc_render(){\n_createElementVNode("h1", null, "夏夜");\n}', ';AACA')
    expect(new TextDecoder().decode(instrumentVuePreview(maps, vue.url, vue.body))).toContain('import.meta.url,line:2,column:1')
    expect(await locateJsxText(root, maps, { call: { ...call, url: vue.url, line: 2 }, tag: 'h1', value: '夏夜' }))
      .toMatchObject({ name: 'title.vue', line: 2, vueTemplate: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('matches the host selection contract and applies only the observed text revision', () => {
  const { title } = componentAuthorRecordsSchema.parse({ title: {
    kind: 'text', binding: { kind: 'dom', path: [{ tag: 'h1', index: 0 }], baseline: '旧',
      textVersion: 'v1', textRevision: { baseline: '今', text: '新' } },
    overrides: { geometry: { translateX: 5 } },
  } })
  expect(atTextRevision(title!, '其他')).toBe(title)
  const record = atTextRevision(title!, '今')
  expect(record).toMatchObject({ binding: { baseline: '今' }, overrides: { text: '新', geometry: { translateX: 5 } } })
  const rect = createAuthoringFrameGeometry().transformRect({ x: 1, y: 2, width: 8, height: 6 }, [0, 2, -2, 0, 20, 10])
  expect(rect).toEqual({ x: 4, y: 12, width: 12, height: 16 })
  const target = { handle: 't1', kind: 'text', domPath: [{ name: 'h1', index: 0 }], sectionOrder: null,
    rawText: '今', attributeName: null, rect, scriptCreated: false, authoring: { authorKey: 'title', record } }
  expect(htmlPreviewTargetReportSchema.parse(target)).toEqual(hostTargetSchema.parse(target))
  expect(componentAuthorRecordsSchema.safeParse({ title: { ...record, overrides: { geometry: { width: 0 } } } }).success).toBe(false)
})

it('loads the preview and module entry points directly from the shared HTML implementation', () => {
  // Stage 4 removes the forwarding files. Keep the actual capabilities they exposed.
  const entries = import.meta.glob('/src/shared/html/{preview,modules}/*.ts', { eager: true })
  const expected = {
    preview: { htmlPreviewAgent: 'mountHtmlPreviewAgent', elementPaintOrigin: 'elementPaintOrigin',
      htmlPreviewDiagnostics: 'watchHtmlPreviewDiagnostics', htmlPreviewGeometry: 'mountHtmlPreviewGeometry',
      htmlPreviewPagination: 'mountPagination', htmlPreviewPlaceholders: 'mountPlaceholders',
      patchPlacedImage: 'patchPlacedImage', probeHtmlElements: 'probeHtmlElements', vueCallSite: 'vueCallSite',
      authoringDom: 'createDomAuthoring', nestedAuthoringDom: 'createNestedDomAuthoring', ownedDocumentAuthoring: 'installOwnedDocumentAuthoring',
      authoringFrame: 'createAuthoringFrameGeometry', workbookCaption: 'captionFormat', paintHit: 'inlinePlot', htmlBlobCapture: 'installHtmlBlobCapture' },
    modules: { moduleGraph: 'webModuleCompilationInput', viteJsxText: 'locateJsxText', viteVueText: 'instrumentVuePreview' },
  }
  for (const [folder, files] of Object.entries(expected)) for (const [file, name] of Object.entries(files)) {
    const exports = entries['/src/shared/html/' + folder + '/' + file + '.ts'] as Record<string, unknown>
    expect(exports[name], file + ' ' + name).toBeTypeOf('function')
  }
})
