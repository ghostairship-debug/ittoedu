import { glxBehaviorOutlets } from '../../shared/html/glxBehaviorOutlets'
import { indexHtmlElements } from '../../shared/html/htmlSourceScanner'
import { blockScale } from '../../shared/workbench/glxBlockDisplay'
import { isGlxImage, renderGlxImage } from '../../shared/workbench/glxImageDisplay'
import { svgRegions } from './svgLayers'
import { columnName, position, rangeBetween, rangeContains } from '../../shared/workbench/xlsxCoordinates'
import { backgroundForPage, blocksForPage, blockVisibleForReader, entryPage, parseProject, type ProjectData, type ProjectInput } from '../v2/guolingProject'
import { sharedPageSource } from '../v2/sharedPageSource'
import { sharedPageBridge } from '../../shared/html/v2/sharedPageBridge'
import { compileHtml, escapeHtml, inlineMedia, mediaSource, minify, readerOnly, ReaderSources, renderTextOriginal, type ResolveMedia } from './html'
import { readerMediaPlayback, renderMedia } from './media'
import { readerNavigation, usesToc, variableRuntime } from './navigation'
import { hasScopedReadings, placedReadings, precomputeWorkbook, workbookScript, type PublicSheets, type WorkbookAdapter } from './workbook'

export { safeTransformOptions } from './html'
export { precomputeWorkbook, type WorkbookAdapter } from './workbook'

type Profile = 'safe' | 'enhanced'
type OfficeView = ProjectData['canvas']['blocks'][number]['officeView']
export interface DeliveryOptions {
  profile?: Profile
  /** Print prepares its selected sheets after layout, even for a single HTML page. */
  forceShell?: boolean
  /** Fit the authored canvas to the video viewport without reader chrome. */
  video?: boolean
  /** For authored programs that coordinate with other pages before they are visited. */
  preloadPages?: boolean
  readerProgress?: boolean
  presentation?: boolean
  workbook?: WorkbookAdapter
  /** Render a Word/PPT reader view. The original never enters the HTML asset graph. */
  renderOffice?: (path: string, bytes: Uint8Array, view?: OfficeView) => string | Promise<string>
  media?: ResolveMedia
  protection?: { preventCopy?: boolean; visibleWatermark?: string; invisibleWatermark?: string }
  selfCheck?: (html: string) => Promise<{ errors: string[]; interactionsReady: boolean }>
}
export interface DeliveryResult {
  html: string
  profile: Profile
  diagnostics: string[]
}

const script = async (code: string) => code ? '<script>' + await minify(code) + '</script>' : ''

const tableStyles = 'table.workbook{border-collapse:collapse;width:100%;font:14px/1.35 system-ui,sans-serif;font-variant-numeric:tabular-nums;color:#182636;background:white}' +
  '.workbook caption{text-align:left;font-weight:600;padding:4px 7px;background:#fff}' +
  '.workbook th,.workbook td{padding:3px 6px;border:1px solid #d8e0e8}.workbook th{font-size:12px;color:#475569;background:#eff4f8}' +
  '.workbook thead th{position:sticky;top:0}.workbook td{white-space:pre-wrap;overflow-wrap:anywhere;min-width:3em}.workbook td.number{text-align:right}'

// Leave holes between published cells without allocating the entire sheet.
function emptyColumns(count: number) {
  let html = ''
  // HTML limits a single colspan to 1000 columns.
  for (; count > 0; count -= 1000) html += '<td colspan="' + Math.min(count, 1000) + '"></td>'
  return html
}

function workbookView(sheets: PublicSheets, path: string, view?: Extract<OfficeView, { format: 'xlsx' }>) {
  const [start, end] = view?.range.split(':') ?? []
  const range = start ? rangeBetween(start, end) : undefined
  const readings = placedReadings(sheets, path)?.filter(s => !view || s.name === view.sheet)
  const tables = readings?.map(sheet => {
    const cells = Object.entries(sheet.cells).map(([address, value]) => ({ ...position(address)!, address, value }))
      .filter(cell => !range || rangeContains(range, cell))
      .sort((a, b) => a.column - b.column)
    if (!cells.length) return ''
    const columns = new Set<number>(), rows = new Map<number, { end: number; html: string }>()
    for (const { row, column, address, value } of cells) {
      columns.add(column)
      const line = rows.get(row) ?? { end: 0, html: '' }
      line.html += emptyColumns(columns.size - 1 - line.end) +
        '<td title="' + address + '"' + (typeof value === 'number' ? ' class="number"' : '') + '>' + escapeHtml(String(value ?? '')) + '</td>'
      line.end = columns.size
      rows.set(row, line)
    }
    return '<table class="workbook"><caption>' + escapeHtml(sheet.name) + '</caption><thead><tr><th></th>' +
      [...columns].map(column => '<th scope="col">' + columnName(column) + '</th>').join('') + '</tr></thead><tbody>' +
      [...rows].sort(([a], [b]) => a - b).map(([row, line]) =>
        '<tr><th scope="row">' + row + '</th>' + line.html + emptyColumns(columns.size - line.end) + '</tr>').join('') +
      '</tbody></table>'
  }).join('')
  if (!tables) throw new Error('请先为 ' + path + ' 的显示范围选择全作读者可见的单元格（数据联动 → 公开单元格）。')
  return tables
}

// A complete unmixed program already implements its own reader. A range,
// custom entry or per-page placement needs the same shell as a mixed deck.
function singleReader(project: ProjectData) {
  const { pages } = project.deck
  if (!pages[0].view) return pages.length === 1
  const { path, view } = pages[0]
  const html = project.files[path]
  if (typeof html !== 'string' || project.deck.navigation === 'linear' || entryPage(project) !== pages[0]) return false
  for (const [i, page] of pages.entries()) {
    if (page.view?.group !== view.group || page.path !== path || page.view.index !== i ||
        page.requires || page.transition || page.demo || page.nextPageId || page.outlets?.length) return false
    const background = backgroundForPage(project, page)
    if (background.color || background.image) return false
  }
  return sharedPageSource(html)?.pages.length === pages.length
}

async function compose(project: ProjectData, options: DeliveryOptions, sources: ReaderSources) {
  const { manifest, deck, canvas, files } = project
  const { pages } = deck
  const { blocks, cameras, states } = canvas
  const sheets = await precomputeWorkbook(project, options.workbook)
  const workbook = workbookScript(sheets)
  const textOriginal = (path: string) => /\.(?:md|markdown|txt)$/i.test(path)
    ? renderTextOriginal(sources.text(path), path) : sources.text(path)
  const first = backgroundForPage(project, pages[0])
  if (!options.forceShell && !options.video && !options.readerProgress && !options.presentation && !deck.teacher && !first.color && !first.image && !blocks.length && !states.length && !cameras.length &&
    !pages[0].demo && !pages[0].nextPageId && !pages[0].outlets?.length && !usesToc(deck) && singleReader(project)) {
    const source = await textOriginal(pages[0].path)
    // Disconnecting the last exit leaves the reusable original intact. Its
    // explicit outlet calls still need to return normally, even without a shell.
    const disconnected = glxBehaviorOutlets(source).length || source.includes('reader.back')
      ? 'window.reader??={outlet(){},back(){return false}};' : ''
    const enter = source.includes('glx.pageshow') ? "addEventListener('load',()=>dispatchEvent(new Event('glx.pageshow')),{once:true});" : ''
    const variables = variableRuntime(deck,[source])
    const store = variables ? `(()=>{const __name=fn=>fn;Object.assign(window.reader??={},${variables}.api)})();` : ''
    return { safe: await compileHtml(source, pages[0].path, sources, await script(disconnected + store + enter + workbookScript(sheets, pages[0].path))) }
  }

  const views = new Map<string, number>()
  const programs = new Map(pages.flatMap(p => p.view ? [[p.path, p.view.kind] as const] : []))
  const documents: string[] = []
  const elements = new Set<string>(['iframe'])
  const sharedMedia = new Set<string>()
  const readerSetup = 'window.reader=window.frameElement?.reader??parent.reader;window.frameElement?.attachReader?.(document);'
  const setup = await script(readerSetup + (workbook ? 'window.workbook=parent.workbook;' : ''))
  async function view(placement: (typeof pages)[number] | (typeof blocks)[number]) {
    const { path, outlets } = placement
    const block = 'frame' in placement ? placement : undefined
    const view = block?.officeView
    if (/\.xlsx$/i.test(path)) return workbookView(sheets, path, view?.format === 'xlsx' ? view : undefined)
    if (/\.(?:html?|docx|pptx|md|markdown|txt)$/i.test(path)) {
      const key = view ? JSON.stringify([path, view]) : path
      if (!views.has(key)) {
        let html: string
        if (!/\.(?:docx|pptx)$/i.test(path)) html = await textOriginal(path)
        else {
          const bytes = files[path]
          if (!(bytes instanceof Uint8Array) || !options.renderOffice) throw new Error('缺少 Office 读者视图 ' + path)
          html = await options.renderOffice(path, bytes, view)
        }
        views.set(key, documents.length)
        const scoped = hasScopedReadings(sheets) && sheets.pages?.has(path)
        const kind = programs.get(path)
        const keys = kind === 'menu' || kind === 'slide' ? sharedPageSource(html)?.pages.map(p => p.key) : undefined
        const bridge = kind && sharedPageBridge(html, kind, keys)
        const bootstrap = scoped ? await script(readerSetup + workbookScript(sheets, path)) : setup
        documents.push(await compileHtml(bridge ? bridge.source : html, path, sources, bootstrap + (bridge ? await script(bridge.script) : '')))
      }
      const exits = outlets?.length ? ` data-outlets="${escapeHtml(JSON.stringify(outlets))}"` : ''
      // An empty iframe still creates a browsing context and a JS realm.
      // The inert template is consumed exactly once on first visit.
      return `<template data-frame><iframe title="内容" data-view="${views.get(key)}"${exits}></iframe></template>`
    }
    if (isGlxImage(path)) {
      elements.add('img')
      return renderGlxImage(escapeHtml(sources.asset(path)), block, svgRegions(block, files[path]))
    }
    const media = inlineMedia(project, path) ?? mediaSource(path, options.media)
    if (media.mime.startsWith('image/')) {
      elements.add('img')
      return renderGlxImage(media.url, block)
    }
    const tag = media.mime.startsWith('audio/') ? 'audio' : 'video'
    // Printing lays out every page simultaneously. A shared player cannot
    // move across the paper, so each applicable page needs its own visual.
    if (block?.global && !options.forceShell) sharedMedia.add(block.id)
    elements.add(tag)
    return renderMedia(tag, media.url, block, file => sources.asset(file))
  }

  const sections: string[] = []
  const backgrounds = new Map<string, { name: string; selectors: string[] }>()
  function picture(path: string) {
    if (!backgrounds.has(path)) backgrounds.set(path, { name: 'bg' + backgrounds.size, selectors: [] })
    return backgrounds.get(path)!
  }
  for (const page of pages) {
    const { color, image } = backgroundForPage(project, page)
    const background = image ? ` class="${picture(image).name}"` : ''
    const fill = color ? ';background-color:' + color : ''
    const items = [await view(page)]
    for (const [index, block] of blocksForPage(project, page.id).entries()) {
      const { x, y, w, h } = block.frame
      const hidden = blockVisibleForReader(block) ? '' : ' hidden'
      const band = block.zoomBand ? ` data-zoom-band="${escapeHtml(JSON.stringify(block.zoomBand))}"` : ''
      const trigger = block.onClick && !block.onClick.disabled ? ` data-placement="${escapeHtml(JSON.stringify(block.onClick))}"` : ''
      const scale = blockScale(block)
      const style = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${index + 1}` +
        (block.rotation || block.onClick ? ';transform-origin:center' : '') +
        (block.rotation ? `;transform:rotate(${block.rotation}deg)` : '') +
        (block.opacity !== undefined ? ';opacity:' + block.opacity : '') + (scale ? ';overflow:hidden' : '')
      const content = sharedMedia.has(block.id) ? '' : await view(block)
      const slot = sharedMedia.has(block.id) ? ' data-shared-media' : ''
      const scaled = scale && content ? `<div style="width:${scale.width}px;height:${scale.height}px;transform-origin:${scale.transformOrigin};transform:${scale.transform}">${content}</div>` : content
      items.push(`<div data-block="${escapeHtml(block.id)}"${trigger}${hidden}${slot}${band} style="${style}">${scaled}</div>`)
    }
    sections.push(`<section hidden data-page="${escapeHtml(page.id)}"${background} style="width:${page.width}px;height:${page.height}px${fill}">` +
      items.join('') + '</section>')
  }

  // One embedded image per original, including inherited backgrounds.
  // The reader already carries the current state on its section. Reuse it
  // so restoring progress or leaving a step also restores inherited styles.
  let backgroundStyles = ''
  for (const { id, background } of states) if (background) {
    const key = id.replace(/[^a-z0-9_-]/giu, c => '\\' + c.codePointAt(0)!.toString(16) + ' ')
    const selector = 'section[data-state="' + key + '"]'
    if (background.color) backgroundStyles += selector + '{background-color:' + background.color + '!important}'
    if (background.image) picture(background.image).selectors.push(selector)
  }
  for (const [path, { name, selectors }] of backgrounds)
    backgroundStyles += ['.' + name, ...selectors].join(',') + `{background:url("${sources.asset(path)}") center/cover no-repeat}`
  const readerProject = options.video && deck.teacher ? { ...project, deck: { ...deck, teacher: undefined } } : project
  const navigation = (compact: boolean) => readerNavigation(readerProject, documents, compact, sharedMedia.size > 0,
    options.forceShell ? 'print' : options.preloadPages ? 'all' : 'visit', !!options.readerProgress && !options.forceShell,
    !!options.presentation && !options.forceShell)
  const { controls, styles, runtime } = navigation(false)
  const shell = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escapeHtml(manifest.title) + '</title><style>' +
    'body{margin:0;overflow:hidden}section,[data-block]{position:absolute;overflow:auto;transform-origin:0 0}section{overflow:hidden}' +
    // Hidden documents must still see their authored viewport on first script
    // execution. Keep them offscreen so IntersectionObserver reports inactive.
    'section[hidden],[data-block][hidden]{display:block;visibility:hidden;inset:auto 101% 101% auto!important;transform:none!important}' +
    // Skip offscreen frame painting without collapsing the initial viewport.
    // Applying this to the section instead gives nested canvases a 0×0 layout.
    'section[hidden] iframe,[data-block][hidden] iframe{content-visibility:hidden}' +
    [...elements].join(',') + '{display:block;border:0;width:100%;height:100%;object-fit:contain}' +
    (blocks.some(block => /\.xlsx$/i.test(block.path)) ? tableStyles : '') +
    backgroundStyles + styles + (options.video ? 'body>nav{display:none}' : '') +
    '</style></head><body>' + sections.join('') + controls
  // Each original was already compiled once. Pass the documents as the
  // navigation's views argument so esbuild only processes the reader code.
  // Keep JSON string contents out of the HTML script end and escape states.
  const viewData = JSON.stringify(documents).replace(/<(?=\/script|!--)/gi, '\\u003c')
  const playback = !options.forceShell && (elements.has('video') || elements.has('audio')) ? ';' + readerMediaPlayback(project) : ''
  const finish = async (navigation: string) => {
    const start = await minify('function startReader(views){' + workbook + navigation + playback + '}')
    return readerOnly(shell + '<script>(' + start + ')(' + viewData + ')</script></body></html>')
  }
  // Keep the exact safe build for fallback. Only regenerate private navigation
  // code, never recompile authored documents, resolve media or recalculate data.
  return { safe: await finish(runtime), compact: cameras.length || states.length
    ? () => finish(navigation(true).runtime) : undefined }
}

async function enhance(safe: string, options: DeliveryOptions) {
  const { preventCopy = true, visibleWatermark, invisibleWatermark } = options.protection ?? {}
  const additions = (visibleWatermark ? '<div aria-hidden="true" style="position:fixed;right:1em;top:1em;opacity:.45;pointer-events:none;z-index:2147483647">' +
    escapeHtml(visibleWatermark) + '</div>' : '') + (invisibleWatermark ? '<span hidden>' + escapeHtml(invisibleWatermark) + '</span>' : '') +
    (preventCopy ? await script(`
      // Intern repeated DOM names as private parameters of this generated
      // closure only. The browser still receives the exact public names.
      ((listen, child) => {
        const protectedDocs = new WeakSet()
        function protect(doc) {
          if (!doc || protectedDocs.has(doc)) return
          protectedDocs.add(doc)
          doc.documentElement.style.userSelect = 'none'
          for (const type of ['copy','selectstart']) doc[listen](type, event => {
            const origin = event.composedPath()[0] ?? event.target
            const element = origin?.nodeType === 3 ? origin.parentElement : origin
            if (!element?.matches?.(':read-write')) event.preventDefault()
          }, true)
          doc[listen]('load', event => {
            if (event.target.localName === 'iframe') protect(event.target[child])
          }, true)
          for (const frame of doc.querySelectorAll('iframe')) protect(frame[child])
        }
        protect(document)
      })('addEventListener','contentDocument')`) : '')
  // Nested body tags inside templates and SVG are not the document body.
  const { elements } = indexHtmlElements(safe)
  const html = elements.findIndex(node => node.parent === null && node.name === 'html')
  const body = elements.find(node => node.name === 'body' && (node.parent === null || node.parent === html))
  const at = body?.endTag?.start ?? elements[html]?.endTag?.start ?? safe.length
  return readerOnly(safe.slice(0, at) + additions + safe.slice(at))
}

/** Always prepare the safe artifact once. A failed enhanced load must fall back
 * to precisely that build, without another workbook calculation or render. */
export async function compileDelivery(source: ProjectInput | string, options: DeliveryOptions = {}): Promise<DeliveryResult> {
  const project = typeof source === 'string' ? undefined : parseProject(source)
  const sources = project && new ReaderSources(project, path => mediaSource(path, options.media).url)
  const diagnostics = sources?.diagnostics ?? []
  const { safe, compact } = typeof source === 'string'
    ? { safe: await compileHtml(source, '', undefined, '', undefined, '', diagnostics), compact: undefined }
    : await compose(project!, options, sources!)
  if (sources?.externalHosts.size)
    diagnostics.push('网页有外部依赖，未能确认完全离线可用。请断网检查来自 ' + [...sources.externalHosts].join('、') + ' 的资源。')
  const profile = options.profile ?? project?.manifest.exportPolicy ?? 'safe'
  if (profile === 'safe') return { html: safe, profile, diagnostics }
  try {
    if (!options.selfCheck) throw new Error('未提供无头加载自检')
    const html = await enhance(compact ? await compact() : safe, options)
    const { errors, interactionsReady } = await options.selfCheck(html)
    if (errors.length || !interactionsReady) throw new Error(errors.join('；') || '核心交互未挂载')
    return { html, profile, diagnostics }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { html: safe, profile: 'safe', diagnostics: ['增强档自检失败，已回退安全档。' + reason, ...diagnostics] }
  }
}
