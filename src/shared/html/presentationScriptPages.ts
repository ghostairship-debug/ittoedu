import { Lexer, Parser, TextRenderer } from 'marked'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { glxGestureId, writeGlxGesture, type GlxAction } from './v2/glxGesture'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlAttributeSpan, type HtmlSourceToken, type HtmlSpan } from './htmlSourceScanner'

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
  buttons: Map<number, 'next' | 'previous'>, report: (message: string) => void) {
  const { tokens } = scanHtmlSource(content)
  const ids = new Set<string>(), duplicates = new Set<string>()
  for (const token of tokens) {
    const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
    if (!id) continue
    if (ids.has(id)) duplicates.add(id)
    ids.add(id)
  }
  let sequence = 0
  const allocate = () => {
    let id: string
    do { id = 'step-' + ++sequence } while (ids.has(id))
    return id
  }
  const groups = new Map(titles.map(title => [title, [] as string[]]))
  const controls: { next: string[]; previous: string[] } = { next: [], previous: [] }
  // An explicitly marked trigger cannot start inside the very content that
  // it hides. Do not synthesize a replacement control or swallow page clicks.
  const { elements } = indexHtmlElements(content, tokens)
  const tags = new Map(tokens.map(t => [t.span.start, t]))
  const unavailable = (at: number) => elements.some(element => {
    if (element.full.start > at || element.full.end <= at) return false
    return ['head', 'style', 'script', 'template', 'noscript', 'title', 'meta', 'link'].includes(element.name) ||
      tags.get(element.startTag.start)?.attributes?.some(a =>
        ['hidden', 'disabled', 'inert', 'data-guoling-reveal'].includes(a.name) ||
        element.name === 'input' && a.name === 'type' && a.decodedValue?.toLowerCase() === 'hidden' ||
        a.name === 'style' && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|pointer-events\s*:\s*none)\b/i.test(a.decodedValue ?? ''))
  })
  const stepEdits = new Map<number, HtmlSpan & { text: string }>()
  const fallback = (reason: string) => {
    report('逐步展示“' + titles.join('、') + '”' + reason + '。原内容未额外隐藏，请指定独立的图片、文字或按钮来触发。')
  }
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
      if (button === 'next' && unavailable(token.span.start)) continue
      if (assigned && duplicates.has(assigned)) return fallback('中有重名对象 #' + assigned)
      let text = ''
      if (!assigned) {
        assigned = allocate()
        text = 'id="' + assigned + '"'
        if (id) {
          stepEdits.set(id.span.start, { start: id.span.start, end: id.valueSpan ? id.valueSpan.end + id.quote.length : id.span.end, text })
          text = ''
        }
      }
      group.push(assigned)
      stepEdits.set(attr.span.start, { start: attr.span.start, end: attr.valueSpan.end + attr.quote.length, text })
    }
  }
  if (!controls.next.length) return fallback('缺少可用的前进触发物')
  const active = new Map([...edits, ...stepEdits])
  if (controls.next.length === 1 && !controls.previous.length) {
    const actions = [...groups.values()].flatMap((group, step) => group.map((id, index): GlxAction => ({
      kind: 'show', target: glxGestureId(id), reveal: true, nextClick: step > 0 && index === 0, parallel: index > 0,
    })))
    try {
      return writeGlxGesture(applyEdits(content, active), { selector: glxGestureId(controls.next[0]),
        trigger: { kind: 'click' }, branches: [{ actions }] })
    } catch (error) { return fallback(error instanceof Error ? '未接通。' + error.message : '未接通') }
  }
  // Several explicit controls must share one cursor, including reverse steps.
  // Independent click sequences would advance separately and could not rewind.
  const json = (data: unknown) => JSON.stringify(data).replaceAll('<', '\\u003c')
  const text = `<script>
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
  active.set(end, { start: end, end, text })
  return applyEdits(content, active)
}

/** Resolve numbered links after allocating page identities. Relative moves
 * remain relative when an editor reorders pages. */
export function bindPresentationNavigation(page: ScriptPage, pageIds: readonly string[], report: (message: string) => void = () => {}) {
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
  }
  if (page.reveals) {
    const result = bindSteps(content, page.reveals.map(step => step.title), edits, buttons, report)
    if (result !== undefined) return result
  }
  // A reverse step becomes a page turn only when no sequence is installed.
  for (const { start, end, target } of page.navigation ?? []) {
    if (target === 'previous' || !page.reveals && target === 'next')
      edits.set(start, { start, end, text: 'onclick="window.reader?.' + target + '?.();return false"' })
  }
  return applyEdits(content, edits)
}

function applyEdits(content: string, edits: Map<number, HtmlSpan & { text: string }>) {
  let output = '', cursor = 0
  for (const { start, end, text } of [...edits.values()].sort((a, b) => a.start - b.start)) {
    output += content.slice(cursor, start) + text
    cursor = end
  }
  return output + content.slice(cursor)
}

function claimsNavigation({ name, decodedValue }: HtmlAttributeSpan) {
  return ['onclick', 'ondblclick', 'onpointerup', 'ontouchend', 'formaction', 'data-jump', 'data-camera', 'data-state'].includes(name)
    || name === 'href' && decodedValue && decodedValue !== '#'
}

/** A script may enable a button after a choice without taking over its navigation. */
function customNavigationHandlers(script: string, tokens: readonly HtmlSourceToken[]) {
  const click = /\.\s*(?:on(?:click|pointerup|touchend)\s*=|addEventListener\s*\(\s*['"](?:click|pointerup|touchend)['"])/
  const delegated = click.test(script) && /data-guoling-nav|guolingNav/.test(script)
  const actions = new Set([...script.matchAll(/(?:data-guoling-nav\s*=|guolingNav\s*===?)\s*['"]?([\w.:-]+)/g)].map(match => match[1]))
  const owned = new Set<number>()
  const listeners = new Set([...script.matchAll(new RegExp('([\\w$]+)\\s*' + click.source, 'g'))].map(match => match[1]))
  for (const match of script.matchAll(/(?:([\w$]+)\s*=\s*)?(?:document\.)?(getElementById|querySelector(?:All)?)\s*\(\s*(['"])(.*?)\3\s*\)/g)) {
    if (!(match[1] && listeners.has(match[1])) && !click.test(script.slice(match.index! + match[0].length).split(/[;\n]/, 1)[0]!)) continue
    const byId = match[2] === 'getElementById'
    const selector = match[4]!.trim()
    const parsed = /^([a-z][\w-]*)?(?:[.#][\w\u0080-\uFFFF-]+)*$/i.exec(selector)
    if (!byId && (!selector || !parsed)) continue
    const tag = byId ? undefined : parsed?.[1]?.toLowerCase()
    const parts = byId ? ['#' + match[4]] : selector.match(/[.#][^.#]+/g) ?? []
    // A single selector may resolve to an earlier element without a nav marker.
    for (const token of tokens) {
      if (token.kind !== 'start-tag' || tag && token.name !== tag) continue
      const id = token.attributes?.find(a => a.name === 'id')?.decodedValue
      const classes = token.attributes?.find(a => a.name === 'class')?.decodedValue?.split(/\s+/)
      if (!parts.every(part => part[0] === '#' ? id === part.slice(1) : classes?.includes(part.slice(1)))) continue
      owned.add(token.span.start)
      if (match[2] !== 'querySelectorAll') break
    }
  }
  return (token: HtmlSourceToken, value: string) => owned.has(token.span.start) ||
    delegated && (!actions.size || actions.has(value)) || token.attributes?.some(claimsNavigation)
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

  const navigation = /data-guoling-nav/i.test(content)
  const elements = !heading || navigation ? indexHtmlElements(content, tokens).elements : []
  if (!heading) {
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
  const handled = navigation && customNavigationHandlers(scripts, tokens)
  // An image or text inside an existing link must not claim the same click.
  const owners = new Set(navigation ? tokens.filter(t => t.attributes?.some(a =>
    claimsNavigation(a) || a.name === 'data-guoling-nav' && t.name !== 'body' && t.name !== 'html')).map(t => t.span.start) : [])
  const owned = owners.size ? elements.filter(element => owners.has(element.startTag.start)) : []
  const storage = /\b(localStorage|sessionStorage)\s*\.\s*(?:[gs]etItem|removeItem|clear)\s*\(/.exec(scripts)
  if (storage) issues.push({ pageIndex, code: 'isolated-page-storage',
    message: `${context}的脚本包含 ${storage[1]} 调用。隔离预览页无法直接使用该存储。若操作依赖它，跨幕状态可由同一网页内的共享程序维护。脚本已保留。` })
  for (const token of tokens) {
    const attributes = token.attributes
    const nav = token.name !== 'body' && token.name !== 'html' && attributes?.find(attribute => attribute.name === 'data-guoling-nav')
    if (nav && handled && !owned.some(el => el.full.start < token.span.start && token.span.start < el.full.end) &&
        !handled(token, nav.decodedValue ?? '')) {
      const value = nav.decodedValue ?? ''
      const destination = Number(/^page-([1-9]\d*)$/.exec(value)?.[1])
      const target = value === 'next' || value === 'step.next' ? 'next'
        : value === 'previous' || value === 'step.previous' ? 'previous'
        : value === 'course.restart' ? 'restart' : destination <= pageCount ? destination : undefined
      if (nav.valueSpan && target !== undefined) {
        (page.navigation ??= []).push({ start: nav.span.start, end: nav.valueSpan.end + nav.quote.length, target })
      } else issues.push({ pageIndex, code: 'unsupported-page-navigation',
        message: `${context}的导航动作“${value}”没有内置绑定。可用 window.reader.next()、window.reader.previous() 翻页或 window.reader.restart() 重新开始。原对象已保留。` })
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
