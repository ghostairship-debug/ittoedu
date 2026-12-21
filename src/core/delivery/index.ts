import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { parseProject, type ProjectData, type ProjectInput } from '../v2/guolingProject'
import { compileHtml, escapeHtml, mediaSource, minify, readerOnly, ReaderSources, type ResolveMedia } from './html'
import { precomputeWorkbook, workbookScript, type PublicSheets, type WorkbookAdapter } from './workbook'

export { safeTransformOptions } from './html'
export { precomputeWorkbook, type WorkbookAdapter } from './workbook'

type Profile = 'safe' | 'enhanced'
export interface DeliveryOptions {
  profile?: Profile
  workbook?: WorkbookAdapter
  /** Render a Word/PPT reader view. The original never enters the HTML asset graph. */
  renderOffice?: (path: string, bytes: Uint8Array) => string | Promise<string>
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

function workbookView(sheets: PublicSheets, path: string) {
  const readings = sheets.get(path)
  if (!readings?.some(sheet => Object.keys(sheet.cells).length)) throw new Error('缺少已开放的表格区域 ' + path)
  return readings.map(sheet => '<table><caption>' + escapeHtml(sheet.name) + '</caption>' +
    Object.entries(sheet.cells).map(([cell, value]) =>
      '<tr><th>' + cell + '</th><td>' + escapeHtml(String(value ?? '')) + '</td></tr>').join('') + '</table>').join('')
}

// Frames share one compiled source, not one DOM or one JS global scope.
async function compose(project: ProjectData, options: DeliveryOptions) {
  const { manifest, deck, canvas, files } = project
  const { pages } = deck
  const { blocks, cameras, states } = canvas
  const sheets = await precomputeWorkbook(project, options.workbook)
  const workbook = workbookScript(sheets)
  const sources = new ReaderSources(project, options.media)
  if (pages.length === 1 && !blocks.length && !states.length && !pages[0].nextPageId) {
    return compileHtml(sources.text(pages[0].path), pages[0].path, sources, await script(workbook))
  }

  const views = new Map<string, number>()
  const documents: string[] = []
  const elements = new Set<string>(['iframe'])
  const setup = await script('window.reader=parent.reader;' + (workbook ? 'window.workbook=parent.workbook;' : ''))
  async function view(path: string, captions?: string) {
    if (/\.xlsx$/i.test(path)) return workbookView(sheets, path)
    if (/\.(?:html?|docx|pptx)$/i.test(path)) {
      if (!views.has(path)) {
        let html: string
        if (/\.html?$/i.test(path)) html = sources.text(path)
        else {
          const bytes = files[path]
          if (!(bytes instanceof Uint8Array) || !options.renderOffice) throw new Error('缺少 Office 读者视图 ' + path)
          html = await options.renderOffice(path, bytes)
        }
        views.set(path, documents.length)
        documents.push(await compileHtml(html, path, sources, setup))
      }
      return '<iframe title="内容" data-view="' + views.get(path) + '"></iframe>'
    }
    if (/\.(?:jpe?g|gif|png|webp|avif|svg)$/i.test(path)) {
      elements.add('img')
      return '<img alt="" src="' + escapeHtml(sources.asset(path)) + '">'
    }
    const media = mediaSource(path, options.media)
    if (media.mime.startsWith('image/')) {
      elements.add('img')
      return '<img alt="" src="' + media.url + '">'
    }
    const tag = media.mime.startsWith('audio/') ? 'audio' : 'video'
    elements.add(tag)
    const track = captions ? '<track kind="captions" default src="' + sources.asset(captions) + '">' : ''
    return '<' + tag + ' controls src="' + media.url + '">' + track + '</' + tag + '>'
  }

  const sections: string[] = []
  for (const page of pages) {
    const items = [await view(page.path)]
    for (const block of blocks.filter(item => item.pageId === page.id)) {
      const { x, y, w, h, z } = block.frame
      items.push(`<div data-block="${escapeHtml(block.id)}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${z}">` +
        await view(block.path, block.captions) + '</div>')
    }
    sections.push(`<section hidden data-page="${escapeHtml(page.id)}" style="width:${page.width}px;height:${page.height}px">` +
      items.join('') + '</section>')
  }

  const linear = pages.length > 1 && deck.navigation !== 'authored'
  const jumps = linear || pages.some(page => page.nextPageId)
  const actions = [pages.length > 1 && '[data-jump]', cameras.length && '[data-camera]', states.length && '[data-state]']
    .filter(Boolean).join(',')
  const controls = linear ? '<nav><button id="back">上一页</button><button id="next">下一页</button></nav>' : ''
  const entry = Math.max(0, pages.findIndex(page => page.path === manifest.entry))
  const runtime = `
    (() => {
      const pages = [...document.querySelectorAll('[data-page]')], views = ${JSON.stringify(documents)}
      let active, index
      function fit(node = active) {
        const zoom = Math.min(innerWidth / node.offsetWidth, innerHeight / node.offsetHeight)
        active.style.transform = 'translate(' + ((innerWidth - node.offsetWidth * zoom)/2 - node.offsetLeft * zoom) + 'px,' +
          ((innerHeight - node.offsetHeight * zoom)/2 - node.offsetTop * zoom) + 'px) scale(' + zoom + ')'
      }
      function go(id) {
        const page = pages.find(p => p.dataset.page === id)
        if (!page) throw new Error('未知页面 ' + id)
        if (active) active.hidden = true
        active = page
        index = pages.indexOf(page)
        page.hidden = false
        fit()
        ${linear ? `document.getElementById('back').disabled = index === 0
        document.getElementById('next').disabled = !targets[index]` : ''}
      }
      const reader = window.reader = {go}
      ${jumps ? `const targets = ${JSON.stringify(pages.map((page, i) => page.nextPageId ?? pages[i + 1]?.id))}
        reader.next = () => { if (targets[index]) go(targets[index]) }` : ''}
      ${linear ? `document.getElementById('back').onclick = () => { if(index) go(pages[index - 1].dataset.page) }
        document.getElementById('next').onclick = reader.next` : ''}
      ${cameras.length ? `
        reader.camera = id => {
          const camera = ${JSON.stringify(cameras)}.find(c => c.id === id)
          if (!camera) throw new Error('未知镜头 ' + id)
          go(camera.pageId)
          const target = [...active.children].find(b => b.dataset.block === camera.blockId)
          if (!target.hidden) fit(target)
        }` : ''}
      ${states.length ? `
        const states = ${JSON.stringify(states)}
        function show(state) {
          const page = pages.find(p => p.dataset.page === state.pageId)
          page.dataset.state = state.id
          for (const block of page.querySelectorAll('[data-block]')) {
            block.hidden = !!state.visibleBlockIds && !state.visibleBlockIds.includes(block.dataset.block)
          }
        }
        reader.state = id => {
          const state = states.find(s => s.id === id)
          if (!state) throw new Error('未知状态 ' + id)
          go(state.pageId)
          show(state)
        }
        states.filter(s => s.initial).forEach(show)` : ''}
      ${actions ? `function action(event) {
        const target = event.target.closest('${actions}')
        if (!target) return
        event.preventDefault()
        ${pages.length > 1 ? 'if (target.dataset.jump) go(target.dataset.jump)' : ''}
        ${cameras.length ? 'if (target.dataset.camera) reader.camera(target.dataset.camera)' : ''}
        ${states.length ? 'if (target.dataset.state) reader.state(target.dataset.state)' : ''}
      }` : ''}
      go(pages[${entry}].dataset.page)
      addEventListener('resize', () => fit())
      for (const frame of document.querySelectorAll('[data-view]')) {
        ${actions ? "frame.onload = () => frame.contentDocument?.addEventListener('click', action)" : ''}
        frame.srcdoc = views[frame.dataset.view]
      }
    })()`
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escapeHtml(manifest.title) + '</title><style>' +
    'body{margin:0;overflow:hidden}section,[data-block]{position:absolute;overflow:auto;transform-origin:0 0}' +
    [...elements].join(',') + '{display:block;border:0;width:100%;height:100%;object-fit:contain}' +
    (linear ? 'nav{position:fixed;right:8px;bottom:8px}' : '') +
    '</style></head><body>' + sections.join('') + controls + await script(workbook + runtime) + '</body></html>'
}

async function enhance(safe: string, options: DeliveryOptions) {
  const { preventCopy = true, visibleWatermark, invisibleWatermark } = options.protection ?? {}
  const additions = (visibleWatermark ? '<div aria-hidden="true" style="position:fixed;right:1em;top:1em;opacity:.45;pointer-events:none;z-index:2147483647">' +
    escapeHtml(visibleWatermark) + '</div>' : '') + (invisibleWatermark ? '<span hidden>' + escapeHtml(invisibleWatermark) + '</span>' : '') +
    (preventCopy ? await script(`
      (() => {
        function protect(doc) {
          if (!doc) return
          doc.documentElement.style.userSelect = 'none'
          for (const type of ['copy','selectstart']) doc.addEventListener(type, e => e.preventDefault(), true)
        }
        protect(document)
        for (const frame of document.querySelectorAll('iframe')) {
          protect(frame.contentDocument)
          frame.addEventListener('load', () => protect(frame.contentDocument))
        }
      })()`) : '')
  const { tokens } = scanHtmlSource(safe)
  const at = tokens.find(t => t.kind === 'end-tag' && t.name === 'body')?.span.start ?? safe.length
  return readerOnly(safe.slice(0, at) + additions + safe.slice(at))
}

/** Always prepare the safe artifact once. A failed enhanced load must fall back
 * to precisely that build, without another workbook calculation or render. */
export async function compileDelivery(source: ProjectInput | string, options: DeliveryOptions = {}): Promise<DeliveryResult> {
  const project = typeof source === 'string' ? undefined : parseProject(source)
  const safe = typeof source === 'string' ? await compileHtml(source) : readerOnly(await compose(project!, options))
  const profile = options.profile ?? project?.manifest.exportPolicy ?? 'safe'
  if (profile === 'safe') return { html: safe, profile, diagnostics: [] }
  try {
    if (!options.selfCheck) throw new Error('未提供无头加载自检')
    const html = await enhance(safe, options)
    const { errors, interactionsReady } = await options.selfCheck(html)
    if (errors.length || !interactionsReady) throw new Error(errors.join('；') || '核心交互未挂载')
    return { html, profile, diagnostics: [] }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { html: safe, profile: 'safe', diagnostics: ['增强档自检失败，已回退安全档。' + reason] }
  }
}
