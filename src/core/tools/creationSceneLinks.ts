import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { escapeHtmlAttribute } from '../../shared/html/htmlSourceEscaping'
import type { DocumentModel } from '../../shared/workbench/document'
import type { CreationEntryCheck, CreationSceneLink } from '../../shared/workbench/creationWorkflow'
import { modelToProjectData } from '../v2/glxDocumentModel'
import type { ProjectData } from '../v2/guolingProject'

export type CreationLinkOperation = { pageId: string; path: string; at: number; attributes: string }

function namedSceneState(project: ProjectData, pageId: string, name: string) {
  const matches = project.canvas.states.filter(state => state.pageId === pageId && (state.id === name || state.name === name))
  if (matches.length !== 1) throw new Error(`“${pageId}”的命名状态“${name}”缺失或重名`)
  return matches[0]!.id
}

export function planCreationEntryCheck(model: DocumentModel, input: CreationEntryCheck,
  pageId: (path: string) => string | undefined) {
  const project = modelToProjectData(model)
  return input.steps.map(step => {
    if (!('path' in step.expect)) return { ...step, expect: step.expect }
    const id = pageId(step.expect.path)
    if (!id || !project.deck.pages.some(p => p.id === id)) throw new Error(`播放预期“${step.expect.path}”缺少正式场景身份`)
    const stateId = step.expect.state === undefined ? undefined : namedSceneState(project, id, step.expect.state)
    return { ...step, expect: { locationId: id, ...(stateId === undefined ? {} : { stateId }) } }
  })
}

function namedControl(source: string, name: string) {
  const matches: DefaultTreeAdapterTypes.Element[] = []
  const text = (node: DefaultTreeAdapterTypes.Node): string => {
    if ('value' in node) return node.value
    if (!('childNodes' in node)) return ''
    if (!('tagName' in node)) return node.childNodes.map(text).join('')
    const attr = (key: string) => node.attrs.find(a => a.name === key)?.value
    if (['template', 'style', 'script', 'noscript'].includes(node.tagName)
      || attr('hidden') !== undefined || attr('disabled') !== undefined) return ''
    const visible = node.childNodes.map(text).join('')
    const label = attr('aria-label') ?? (node.tagName === 'input' ? attr('value') : undefined) ?? visible
    if ((['button', 'a', 'summary'].includes(node.tagName) || attr('role') === 'button'
      || node.tagName === 'input' && ['button','submit'].includes(attr('type') ?? ''))
      && label.trim() === name) matches.push(node)
    return visible
  }
  text(parse(source, { sourceCodeLocationInfo: true }))
  const control = matches[0], start = control?.sourceCodeLocation?.startTag
  if (matches.length !== 1 || !start) throw new Error(`页面需要一个名称或文字为“${name}”的明确控件`)
  if (control.attrs.some(a => ['data-jump', 'data-jump-when', 'data-state', 'data-camera', 'onclick'].includes(a.name)
    || a.name === 'href' && a.value && a.value !== '#'))
    throw new Error(`“${name}”已有点击动作，未覆盖原跳转`)
  return start.startOffset + 1 + control.tagName.length
}

/** Insert only navigation attributes into the original start tags. The graph
 * stores offsets against a checked revision. It never stores an alternate HTML document. */
export function planCreationSceneLinks(model: DocumentModel, links: readonly CreationSceneLink[],
  pageId: (path: string) => string | undefined): CreationLinkOperation[] {
  const project = modelToProjectData(model)
  const operations: CreationLinkOperation[] = []
  for (const link of links) {
    const from = project.deck.pages.find(page => page.id === pageId(link.from.path))
    const to = project.deck.pages.find(page => page.id === pageId(link.to.path))
    if (!from || !to) throw new Error('跨组跳转必须属于已核对的正式页面')
    const source = project.files[from.path]
    if (typeof source !== 'string') throw new Error('跨组出口页面不能作为文本读取')
    const at = namedControl(source, link.from.control)
    if (operations.some(op => op.path === from.path && op.at === at))
      throw new Error(`同一控件“${link.from.control}”需要多个出口，请在源页实现完整分支`)
    const attribute = (name: string, value: string) => ' ' + name + '="' + escapeHtmlAttribute(value, '"') + '"'
    let attributes = attribute('data-jump', to.id)
    if (link.to.state) attributes += attribute('data-state', namedSceneState(project, to.id, link.to.state))
    if (link.from.states) attributes += attribute('data-jump-when', JSON.stringify(link.from.states.map(s => namedSceneState(project, from.id, s))))
    operations.push({ pageId: from.id, path: from.path, at, attributes })
  }
  return operations
}

export function applyCreationLinks(model: DocumentModel, operations: readonly CreationLinkOperation[]) {
  const project = modelToProjectData(model)
  const files: Record<string, string> = Object.create(null)
  for (const op of [...operations].sort((a,b) => b.at - a.at)) {
    const source = files[op.path] ?? project.files[op.path]
    if (!project.deck.pages.some(page => page.id === op.pageId && page.path === op.path) || typeof source !== 'string')
      throw new Error('待接线页面与正式工程不一致')
    files[op.path] = source.slice(0, op.at) + op.attributes + source.slice(op.at)
  }
  return files
}
