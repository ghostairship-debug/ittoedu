import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import type { HtmlSourceEditLeafCommand } from '../../shared/html/sourceEditCommands'
import { writeGlxGesture, type GlxGesture } from '../../shared/html/v2/glxGesture'
import type { DeliveryScopeIssue } from './glxDeliveryScope'
import { htmlOwner, localReference } from './glxDeliveryFiles'
import { flowElements, inspectFlowHtml } from './glxFlowHtml'
import type { ProjectData } from './guolingProject'
import { pathKey } from './projectPaths'

type Redirect = (issue: DeliveryScopeIssue) => string | null | undefined
type Owner = ProjectData['deck']['pages'][number] | ProjectData['canvas']['blocks'][number]
type Options = { remap?: ReadonlyMap<string, string>; preserveDisabled?: boolean }

function origin(owner: Owner) {
  return 'pageId' in owner ? { from: owner.pageId, path: owner.path, blockId: owner.id }
    : { from: owner.id, path: owner.path }
}

function placement(owner: Owner, ids: Set<string>, redirect: Redirect, options: Options) {
  const host = origin(owner)
  if ('nextPageId' in owner && owner.nextPageId && !ids.has(owner.nextPageId)) {
    const to = redirect({ ...host, label: '固定跳转', to: owner.nextPageId })
    if (to === null) delete owner.nextPageId
    else if (to) owner.nextPageId = to
  }
  if (owner.outlets) {
    owner.outlets = owner.outlets.filter(link => {
      if (!link.pageId || ids.has(link.pageId)) return true
      const to = link.disabled && !options.preserveDisabled ? null : redirect({ ...host, label: '出口 ' + link.id, to: link.pageId })
      if (to && to !== link.pageId) { link.pageId = to; delete link.cameraId; delete link.stateId }
      return to !== null
    })
    if (!owner.outlets.length) delete owner.outlets
  }
  if ('onClick' in owner && owner.onClick?.pageId && !ids.has(owner.onClick.pageId)) {
    const link = owner.onClick
    const to = link.disabled && !options.preserveDisabled ? null : redirect({ ...host, label: owner.name || '放置互动', to: owner.onClick.pageId })
    if (to === null) {
      if (link.emphasis) { delete link.pageId; delete link.cameraId; delete link.stateId }
      else delete owner.onClick
    } else if (to && to !== link.pageId) { link.pageId = to; delete link.cameraId; delete link.stateId }
  }
}

/** The same authored sites used by the flow editor. A program call that was
 * only observed is never rewritten by substituting IDs in script text. */
export function projectDeliveryRoutes(project: ProjectData, draft: ProjectData, redirect: Redirect, options: Options = {}) {
  const seen = new Set<string>()
  const ids = new Set(draft.deck.pages.map(p => p.id))
  for (const owner of [...draft.deck.pages, ...draft.canvas.blocks]) {
    placement(owner, ids, redirect, options)
    const { path } = owner
    let text = draft.files[path]
    if (seen.has(path) || typeof text !== 'string' || !/\.html?$/i.test(path)) continue
    seen.add(path)
    const host = origin(owner)
    const original = text
    const nodes = flowElements(text)
    const commands: HtmlSourceEditLeafCommand[] = []
    const edits = new Map<GlxGesture, GlxGesture>()
    const base = htmlOwner(path, scanHtmlSource(text).tokens)
    for (const item of inspectFlowHtml(text, nodes)) {
      const node = nodes[item.slot], a = node?.attributes
      if (node?.name === 'a' && node.address && a.href && !['download', 'data-jump', 'data-camera', 'data-state'].some(k => k in a)) {
        const linked = localReference(base, a.href)
        const matches = linked ? project.deck.pages.filter(p => pathKey(p.path) === pathKey(linked)) : []
        if (matches.length === 1 && !ids.has(matches[0].id)) {
          const to = redirect({ ...host, label: item.label, to: matches[0].id })
          if (to !== undefined) commands.push({ type: 'attributes', target: node.address,
            patch: to ? { href: '#', 'data-jump': to } : { href: null } })
        }
      }
      // Copying pages changes explicit page identities. Keep the source's
      // companion state/camera keys so the copied placement can resolve them.
      const mappedJump = a?.['data-jump'] && options.remap?.get(a['data-jump'])
      if (mappedJump && node.address) commands.push({ type: 'attributes', target: node.address, patch: { 'data-jump': mappedJump } })
      for (const route of item.routes) {
        const control = route.cameraId ?? route.stateId
        const controls = route.cameraId ? project.canvas.cameras : project.canvas.states
        const resolved = control && (controls.find(c => c.pageId === (route.to ?? host.from) && c.sourceIds?.includes(control))
          ?? controls.find(c => c.id === control))
        const target = route.to ?? (resolved ? resolved.pageId : undefined)
        if (!target || mappedJump && !route.site && route.to === a['data-jump']) continue
        const mapped = route.to && options.remap?.get(route.to)
        if (ids.has(target) && !mapped) continue
        const readonly = !route.site && !route.original
        const to = mapped ?? (route.disabled && !options.preserveDisabled ? null :
          redirect({ ...host, label: item.label, to: target, ...(readonly && { readonly }) }))
        if (to === undefined || readonly) continue
        if (route.original?.node.address) commands.push({ type: 'attributes', target: route.original.node.address,
          patch: route.original.patch(to ?? '') })
        if (route.site) {
          const { gesture, branch, index } = route.site
          if (!edits.has(gesture)) edits.set(gesture, structuredClone(gesture))
          const actions = edits.get(gesture)!.branches[branch].actions
          if (to === null) delete actions[index]
          else actions[index] = { ...actions[index], kind: 'page', target: to }
        }
      }
    }
    if (commands.length) {
      const result = applyHtmlSourceEdit(text, { type: 'batch', commands })
      if (!result.ok) throw new Error(path + ' · ' + result.message)
      text = result.source
    }
    for (const [before, after] of edits) {
      for (const branch of after.branches) branch.actions = branch.actions.filter(Boolean)
      after.branches = after.branches.filter(branch => branch.actions.length)
      text = writeGlxGesture(text, after.branches.length ? after : null, before)
    }
    if (original !== text) draft.files[path] = text
  }
}
