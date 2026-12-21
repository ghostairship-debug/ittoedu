import { Lexer, Parser, TextRenderer } from 'marked'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlAttributeSpan, type HtmlSpan } from './htmlSourceScanner'

export interface ScriptPage {
  kind: 'slide'
  title: string
  content?: string
  reveals?: { title: string; show: string[] }[]
  navigation?: (HtmlSpan & { target: 'next' | 'previous' | 'restart' | number })[]
}

export interface ScriptIssue { pageIndex?: number; message: string; code?: 'unsupported-page-navigation' | 'isolated-page-storage' }

/** Compile named steps into a self-contained HTML page. Keep author IDs and
 * layout intact, including for several elements revealed in the same step. */
function bindSteps(content: string, titles: string[], edits: Map<number, HtmlSpan & { text: string }>,
  buttons: Map<number, 'next' | 'previous'>) {
  const { tokens } = scanHtmlSource(content)
  const ids = new Set(tokens.map(token => token.attributes?.find(a => a.name === 'id')?.decodedValue))
  let sequence = 0
  const allocate = () => {
    let id: string
    do { id = 'step-' + ++sequence } while (ids.has(id))
    return id
  }
  const groups = new Map(titles.map(title => [title, [] as string[]]))
  const controls: { next: string[]; previous: string[] } = { next: [], previous: [] }
  for (const token of tokens) {
    const attributes = token.attributes
    if (!attributes) continue
    const id = attributes.find(a => a.name === 'id')
    let assigned = id?.decodedValue
    for (const attr of attributes) {
      const button = buttons.get(attr.span.start)
      const group = button ? controls[button] : attr.name === 'data-guoling-reveal'
        ? groups.get(attr.decodedValue?.trim() ?? '') : undefined
      if (!group || !attr.valueSpan) continue
      let text = ''
      if (!assigned) {
        assigned = allocate()
        text = 'id="' + assigned + '"'
        if (id) {
          edits.set(id.span.start, { start: id.span.start, end: id.valueSpan ? id.valueSpan.end + id.quote.length : id.span.end, text })
          text = ''
        }
      }
      group.push(assigned)
      edits.set(attr.span.start, { start: attr.span.start, end: attr.valueSpan.end + attr.quote.length, text })
    }
  }
  let text = ''
  if (!controls.next.length) {
    for (const action of ['previous', 'next'] as const) {
      if (controls[action].length) continue
      const id = allocate()
      controls[action].push(id)
      text += '<button type="button" id="' + id + '">' + (action === 'next' ? '下一步' : '上一步') + '</button>'
    }
  }
  const json = (data: unknown) => JSON.stringify(data).replaceAll('<', '\\u003c')
  text += `<script>
(() => {
  const elements = ids => ids.map(id => document.getElementById(id)).filter(Boolean)
  const steps = ${json([...groups.values()])}.map(elements)
  const controls = ${json(controls)}
  let shown = 0
  function display(step, visible) {
    for (const item of step) {
      item.inert = !visible
      item.style.visibility = visible ? '' : 'hidden'
    }
  }
  for (const step of steps) display(step, false)
  for (const button of elements(controls.next)) button.addEventListener('click', event => {
    event.preventDefault()
    if (shown < steps.length) display(steps[shown++], true)
    else window.reader?.next?.()
  })
  for (const button of elements(controls.previous)) button.addEventListener('click', event => {
    event.preventDefault()
    if (shown) display(steps[--shown], false)
    else window.reader?.previous?.()
  })
})()
</script>`
  const end = tokens.find(token => token.kind === 'end-tag' && token.name === 'body')?.span.start ?? content.length
  edits.set(end, { start: end, end, text })
}

/** Resolve numbered links after allocating page identities. Relative moves
 * remain relative when an editor reorders pages. */
export function bindPresentationNavigation(page: ScriptPage, pageIds: readonly string[]): string {
  const content = page.content ?? ''
  if (!page.navigation && !page.reveals) return content
  const edits = new Map<number, HtmlSpan & { text: string }>()
  const buttons = new Map<number, 'next' | 'previous'>()
  for (const { start, end, target } of page.navigation ?? []) {
    if (typeof target === 'number') {
      const id = pageIds[target - 1]
      if (id) edits.set(start, { start, end, text: 'data-jump="' + escapeHtmlAttribute(id, '"') + '"' })
    } else if (target === 'restart') {
      edits.set(start, { start, end, text: 'onclick="if(window.reader?.restart)window.reader.restart();else location.reload();return false"' })
    } else if (page.reveals) buttons.set(start, target)
    else edits.set(start, { start, end, text: 'onclick="window.reader?.' + target + '?.();return false"' })
  }
  if (page.reveals) bindSteps(content, page.reveals.map(step => step.title), edits, buttons)
  let output = '', cursor = 0
  for (const { start, end, text } of [...edits.values()].sort((a, b) => a.start - b.start)) {
    output += content.slice(cursor, start) + text
    cursor = end
  }
  return output + content.slice(cursor)
}

/** A script may enable a button after a choice without taking over its navigation. */
function customButtonHandlers(script: string) {
  const click = /\.\s*(?:onclick\s*=|addEventListener\s*\(\s*['"]click['"])/
  const delegated = click.test(script) && /data-guoling-nav|guolingNav/.test(script)
  const actions = new Set([...script.matchAll(/(?:data-guoling-nav\s*=|guolingNav\s*===?)\s*['"]?([\w.:-]+)/g)].map(match => match[1]))
  const selectors: string[][] = []
  const listeners = new Set([...script.matchAll(/([\w$]+)\s*\.\s*(?:onclick\s*=|addEventListener\s*\(\s*['"]click['"])/g)].map(match => match[1]))
  for (const match of script.matchAll(/(?:([\w$]+)\s*=\s*)?(?:document\.)?(getElementById|querySelector(?:All)?)\s*\(\s*(['"])(.*?)\3\s*\)/g)) {
    if (!(match[1] && listeners.has(match[1])) && !click.test(script.slice(match.index! + match[0].length).split(/[;\n]/, 1)[0]!)) continue
    if (match[2] === 'getElementById') selectors.push(['#' + match[4]])
    else {
      // Match all qualifiers on one button, so button#close.action cannot claim another .action.
      const selector = match[4]!.trim()
      if (selector && /^(?:button)?(?:[.#][\w\u0080-\uFFFF-]+)*$/i.test(selector))
        selectors.push(selector.match(/[.#][^.#]+/g) ?? [])
    }
  }
  return (attributes: readonly HtmlAttributeSpan[], value: string) => {
    if (delegated && (!actions.size || actions.has(value)) || attributes.some(({ name }) =>
      name === 'onclick' || name === 'formaction' || name === 'data-jump')) return true
    const id = attributes.find(attribute => attribute.name === 'id')?.decodedValue
    const classes = attributes.find(attribute => attribute.name === 'class')?.decodedValue?.split(/\s+/)
    return selectors.some(parts => parts.every(part => part[0] === '#' ? id === part.slice(1) : classes?.includes(part.slice(1))))
  }
}

export function pageFromHtml(content: string, heading: string, pageIndex: number, pageCount: number, issues: ScriptIssue[], origin: 'script' | 'inline' = 'script'): ScriptPage {
  const number = pageIndex + 1
  const context = (origin === 'script' ? '呈现脚本' : '') + `第 ${number} 页` + (heading ? `“${heading}”` : '')
  const page: ScriptPage = { kind: 'slide', title: heading || `第 ${number} 页` }
  const { tokens, diagnostics } = scanHtmlSource(content)
  for (const diagnostic of diagnostics)
    issues.push({ pageIndex, message: `${context}的 HTML 有${diagnostic.message}，已保留${origin === 'script' ? '围栏内' : ''}原文供装配。` })
  if (!tokens.some(token => token.kind === 'start-tag'
    || token.kind === 'text' && content.slice(token.span.start, token.span.end).trim())) {
    issues.push({ pageIndex, message: `${context}${origin === 'script' ? '的 html 围栏里' : ''}没有页面内容。` })
    return page
  }

  if (!heading) {
    const elements = indexHtmlElements(content, tokens).elements
    // A styled page title often precedes h2s inside cards or exercises.
    // Prefer a semantic h1, then read heading candidates in document order.
    const titles = new Set(tokens.filter(token => token.attributes?.some(attribute =>
      attribute.name === 'class' && attribute.decodedValue?.split(/\s+/).some(name => /^(?:slide-|page-)?title$/i.test(name))
      || attribute.name === 'role' && attribute.decodedValue === 'heading')).map(token => token.span.start))
    const candidates = [
      ...elements.filter(element => element.name === 'h1'),
      ...elements.filter(element => /^h[2-6]$/.test(element.name) || titles.has(element.startTag.start)),
      ...(origin === 'inline' ? elements.filter(element => element.name === 'title') : []),
    ]
    for (const element of candidates) {
      const title = decodeHtmlEntities(tokens.filter(token => (token.kind === 'text' || token.rawKind === 'rcdata')
        && token.span.start >= element.content.start && token.span.end <= element.content.end)
        .map(token => content.slice(token.span.start, token.span.end)).join('')).trim()
      if (title) { page.title = title; break }
    }
  }
  const steps = new Map<string, string[]>()
  const scripts = tokens.filter(token => token.kind === 'raw-text' && token.rawKind === 'script')
    .map(token => content.slice(token.span.start, token.span.end)).join('\n')
  const handled = customButtonHandlers(scripts)
  const storage = /\b(localStorage|sessionStorage)\s*\.\s*(?:[gs]etItem|removeItem|clear)\s*\(/.exec(scripts)
  if (storage) issues.push({ pageIndex, code: 'isolated-page-storage',
    message: `${context}的脚本包含 ${storage[1]} 调用。隔离预览页无法直接使用该存储。若操作依赖它，跨幕状态可由同一网页内的共享程序维护。脚本已保留。` })
  for (const token of tokens) {
    const attributes = token.attributes
    const nav = token.name === 'button' && attributes?.find(attribute => attribute.name === 'data-guoling-nav')
    if (nav && !handled(attributes!, nav.decodedValue ?? '')) {
      const value = nav.decodedValue ?? ''
      const destination = Number(/^page-([1-9]\d*)$/.exec(value)?.[1])
      const target = value === 'next' || value === 'step.next' ? 'next'
        : value === 'previous' || value === 'step.previous' ? 'previous'
        : value === 'course.restart' ? 'restart' : destination <= pageCount ? destination : undefined
      if (nav.valueSpan && target !== undefined) {
        (page.navigation ??= []).push({ start: nav.span.start, end: nav.valueSpan.end + nav.quote.length, target })
      } else issues.push({ pageIndex, code: 'unsupported-page-navigation',
        message: `${context}的按钮动作“${value}”没有内置绑定。可用 window.reader.next()、window.reader.previous() 翻页或 window.reader.restart() 重新开始。原按钮已保留。` })
    }
    const reveal = attributes?.find(attribute => attribute.name === 'data-guoling-reveal')
    if (!reveal) continue
    const state = reveal.decodedValue?.trim()
    if (!state) {
      issues.push({ pageIndex, message: `${context}的 <${token.name}> 需要给 data-guoling-reveal 填写揭示步骤名。` })
      continue
    }
    // A label helps describe a step. Binding uses the actual element, so
    // unlabeled elements and identical captions can still reveal separately.
    const name = ['aria-label', 'title', 'alt', 'id']
      .map(key => attributes!.find(attribute => attribute.name === key)?.decodedValue?.trim()).find(Boolean) ?? state
    const names = steps.get(state)
    if (names) names.push(name)
    else steps.set(state, [name])
  }
  return { ...page, content,
    ...(steps.size ? { reveals: Array.from(steps, ([title, show]) => ({ title, show })) } : {}) }
}

/** Opted-in script adoption uses only top-level, language-labelled fences. Prose stays in the author's script. */
export function parsePresentationScriptPages(markdown: string): { pages: ScriptPage[]; sharedCss?: string; issues?: ScriptIssue[] } {
  const pages: ScriptPage[] = [], styles: string[] = [], issues: ScriptIssue[] = []
  const parser = new Parser(), renderer = new TextRenderer()
  renderer.html = () => ''
  let heading = ''
  const blocks = Lexer.lex(markdown)
  const pageCount = blocks.filter(token => token.type === 'code' && token.lang?.trim().toLowerCase() === 'html').length
  for (const token of blocks) {
    if (token.type === 'heading' && /^ {0,3}#/.test(token.raw)) {
      heading = decodeHtmlEntities(token.tokens ? parser.parseInline(token.tokens, renderer) : token.text).trim()
      continue
    }
    if (token.type !== 'code') continue
    const language = token.lang?.trim().toLowerCase()
    if (language !== 'html' && language !== 'css') continue
    // CommonMark accepts an open fence at EOF, which would silently put trailing speaker notes on screen.
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1]
    if (!delimiter) continue
    const close = new RegExp(`\\n {0,3}${delimiter[0]}{${delimiter.length},}[ \\t]*\\n*$`)
    const closed = close.test(token.raw)
    if (!closed) {
      const message = `呈现脚本${heading ? `“${heading}”` : ''}的 ${language} 围栏未闭合。`
      issues.push(language === 'html' ? { pageIndex: pages.length, message } : { message })
    }
    if (language === 'css') {
      if (closed) styles.push(token.text)
      continue
    }
    pages.push(closed ? pageFromHtml(token.text, heading, pages.length, pageCount, issues)
      : { kind: 'slide', title: heading || `第 ${pages.length + 1} 页` })
    heading = ''
  }
  if (!pages.some(page => page.content !== undefined))
    throw new Error('呈现脚本没有可采用的页面。' + (issues.length ? issues.map(issue => issue.message).join('') : '请在每个已完成画面周围使用独立的顶层 html 代码围栏。'))
  return { pages, ...(styles.length ? { sharedCss: styles.join('\n') } : {}), ...(issues.length ? { issues } : {}) }
}
