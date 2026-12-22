import { inspectHtmlSource, type HtmlSourceNode } from '../../shared/html/htmlSourceStructure'
import type { FlowEdge } from './glxFlowSource'
import { canWriteFrame, requestInlineHit } from './glxInlineTarget'
import { elementAt, type EditorHit } from './glxSourceEditing'

/** Locate the actual source of a line without clicking, executing, or moving the page. */
export function locateFlowTarget(root: HTMLElement, edge: FlowEdge, source: string,
  ready: (hit?: EditorHit) => void) {
  const tree = inspectHtmlSource(source)
  const address: EditorHit['path'] = []
  function find(nodes: HtmlSourceNode[]): boolean {
    let index = 0
    for (const node of nodes) {
      if (node.kind === 'text') continue
      address.push({ index: index++, name: node.name, id: node.attributes.id ?? '', className: node.attributes.class ?? '' })
      if (edge.start !== undefined ? node.address?.from === edge.start : edge.tag === 'body' && node.name === 'body') return true
      if (find(node.children)) return true
      address.pop()
    }
    return false
  }
  if (!find(tree.roots)) { ready(); return }
  const controller = new AbortController()
  const observer = new MutationObserver(check)
  const finish = (hit?: EditorHit) => {
    if (controller.signal.aborted) return
    stop()
    ready(hit)
  }
  const timer = window.setTimeout(finish, 4000)
  function stop() {
    observer.disconnect()
    window.clearTimeout(timer)
    controller.abort()
  }
  function check() {
    const hosts = root.querySelectorAll<HTMLElement>('.glx-page-session:not([hidden]) .glx-live-host')
    const host = Array.from(hosts).find(el => el.dataset.path === edge.path && el.dataset.block === edge.blockId)
    const frame = host?.querySelector<HTMLIFrameElement>('iframe.glx-frame')
    if (!frame) return
    if (frame.dataset.stale) return finish()
    if (!canWriteFrame(frame)) return
    observer.disconnect()
    void requestInlineHit({frame, x: 0, y: 0}, controller.signal, undefined, undefined, address).then(hit => {
      const actual = hit && elementAt(tree, hit.path, hit.imageIndex)
      finish(hit && actual?.address?.from === edge.start ? hit : undefined)
    }, () => finish())
  }
  observer.observe(root, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-awaiting', 'data-syncing', 'data-stale'] })
  check()
  return stop
}

/** Preserve the interaction inspector through history only for the same source
 * element. The live frame still remeasures geometry on the next canvas edit. */
export function canResumeBehavior(before: string, after: string, hit: EditorHit) {
  if (before === after) return true
  const old = elementAt(inspectHtmlSource(before), hit.path, hit.imageIndex)
  const current = elementAt(inspectHtmlSource(after), hit.path, hit.imageIndex)
  if (!old || !current || old.name !== current.name) return false
  const id = old.attributes.id
  if (id && id === current.attributes.id) return true
  // Do not carry an ordinal-only selection across an insert/delete/reorder.
  return !!old.address && !!current.address &&
    before.slice(old.address.from, old.address.to) === after.slice(current.address.from, current.address.to)
}
