import { Lexer, Parser, TextRenderer } from 'marked'
import { isAuthorNavigationAction } from './authorNavigation'
import { escapeHtmlAttribute } from './htmlSourceEscaping'
import { decodeHtmlEntities, indexHtmlElements, scanHtmlSource, type HtmlAttributeSpan, type HtmlSpan } from './htmlSourceScanner'

export interface ScriptPage {
  kind: 'slide'
  title: string
  content?: string
  reveals?: { title: string; show: string[] }[]
  navigation?: (HtmlSpan & { target: 'step.next' | 'step.previous' | number })[]
}

export interface ScriptIssue { pageIndex?: number; message: string; code?: 'unsupported-page-navigation' | 'isolated-page-storage' }

/** Resolve one-based script references only after this batch has allocated its page identities. */
export function bindPresentationNavigation(page: Pick<ScriptPage, 'content' | 'navigation'>, surfaceIds: readonly string[]): string {
  const content = page.content ?? ''
  if (!page.navigation) return content
  let output = '', cursor = 0
  for (const { start, end, target } of page.navigation) {
    if (typeof target === 'number') {
      const id = surfaceIds[target - 1]
      if (!id) continue
      output += content.slice(cursor, start) + 'data-guoling-nav="scene.go" data-guoling-page-id="' + escapeHtmlAttribute(id, '"') + '"'
    } else output += content.slice(cursor, start) + target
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
      name === 'onclick' || name === 'formaction' || name === 'data-guoling-page-id')) return true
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
    message: `${context}的脚本包含 ${storage[1]} 调用。隔离页无法直接使用该存储。若操作依赖它，跨幕状态可由共享程序维护，关闭后仍要继续时可用 window.courseProgressReady。脚本已保留。` })
  for (const token of tokens) {
    const attributes = token.attributes
    const nav = token.name === 'button' && attributes?.find(attribute => attribute.name === 'data-guoling-nav')
    if (nav && !isAuthorNavigationAction(nav.decodedValue) && !handled(attributes!, nav.decodedValue ?? '')) {
      const value = nav.decodedValue ?? ''
      const destination = Number(/^page-([1-9]\d*)$/.exec(value)?.[1])
      if (nav.valueSpan && (value === 'next' || value === 'previous')) {
        (page.navigation ??= []).push({ ...nav.valueSpan, target: value === 'next' ? 'step.next' : 'step.previous' })
      } else if (nav.valueSpan && destination <= pageCount) {
        (page.navigation ??= []).push({ start: nav.span.start, end: nav.valueSpan.end + nav.quote.length, target: destination })
      } else issues.push({ pageIndex, code: 'unsupported-page-navigation',
        message: `${context}的按钮动作“${value}”没有内置绑定。逐步推进或回看用 step.next、step.previous，清空进度并从头开始用 course.restart。原按钮已保留。` })
    }
    const reveal = attributes?.find(attribute => attribute.name === 'data-guoling-reveal')
    if (!reveal) continue
    const state = reveal.decodedValue?.trim()
    if (!state) {
      issues.push({ pageIndex, message: `${context}的 <${token.name}> 需要给 data-guoling-reveal 填写揭示步骤名。` })
      continue
    }
    // The measurement assembler names independent objects from these attributes in this order.
    const name = ['aria-label', 'title', 'alt'].map(key => attributes!.find(attribute => attribute.name === key)?.decodedValue).find(Boolean)
    if (!name?.trim()) {
      issues.push({ pageIndex, message: `${context}的揭示步骤“${state}”需要在 <${token.name}> 上用 aria-label 命名要显示的对象。` })
      continue
    }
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
