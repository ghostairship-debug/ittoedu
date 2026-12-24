import { canDropPlacement, type ProjectData } from '../../core/v2/guolingProject'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { glxGestureSelector, writeGlxGesture, type GlxAction, type GlxGesture, type GlxTrigger } from '../../shared/html/v2/glxGesture'
import { flowElements, type GestureSite, type OriginalSite } from '../../core/v2/glxFlowHtml'
import type { FlowEdge, FlowEdit, FlowGraph, FlowResult, FlowSource } from './glxFlowSource'
import type { Operations } from './glxPageOperations'

export function placementTriggers(path: string) {
  return isGlxImage(path)
    ? ['click', 'dblclick', 'swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'drop'] as const
    : ['click'] as const
}

function attributes(source: string, site: OriginalSite, page: string, camera?: string, state?: string) {
  const patch = site.patch(page)
  if (camera && patch.href) { patch.href = '#'; patch['data-jump'] = page }
  if (camera) patch['data-camera'] = camera
  if (state) patch['data-state'] = state
  const result = applyHtmlSourceEdit(source, { type: 'attributes', target: site.node.address!, patch })
  if (!result.ok) throw new Error(result.message)
  return result.source
}

function removeAction(source: string, { gesture, branch, index }: GestureSite) {
  const next = structuredClone(gesture)
  const actions = next.branches[branch].actions
  const [removed] = actions.splice(index, 1)
  if (!removed.parallel && actions[index]?.parallel) delete actions[index].parallel
  if (!actions.length) next.branches.splice(branch, 1)
  return writeGlxGesture(source, next.branches.length ? next : null, gesture)
}

function trigger(value: string, edit: FlowEdit, previous: GlxTrigger | undefined, target?: string): GlxTrigger {
  if (value.startsWith('swipe-')) {
    const direction = value.slice(6)
    if (direction === 'left' || direction === 'right' || direction === 'up' || direction === 'down') return { kind: 'swipe', direction }
  }
  switch (value) {
    case 'click': case 'dblclick': case 'drag': case 'enter': case 'ended': case 'animationend': return { kind: value }
    case 'time': {
      const seconds = edit.seconds ?? previous?.seconds
      if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) throw new Error('请填写有效的播放秒数。')
      return { kind: value, seconds }
    }
    case 'state': case 'event': {
      const name = (edit.name ?? previous?.name)?.trim()
      if (!name) throw new Error(value === 'state' ? '请选择触发状态。' : '请填写事件名称。')
      return { kind: value, name }
    }
    case 'drop': {
      target ??= edit.target || previous?.target
      if (!target) throw new Error('请选择拖入目标。')
      return { kind: value, target }
    }
    default: throw new Error('请为这个对象选择实际触发方式。')
  }
}

export function existingResponse(edges: FlowEdge[], source: FlowSource, kind: string, except?: string) {
  if (['event', 'time', 'drop', 'animationend', 'state'].includes(kind)) return
  return edges.find(e => e.id !== except && e.trigger === kind &&
    (e.sourceId === source.id || source.parents?.includes(e.sourceId)))
}

// A graph edit prepares the same original and project operations as a local
// gesture edit. Nothing is published until the desktop transaction succeeds.
export function writeFlow(project: ProjectData, graph: FlowGraph, edit: FlowEdit): FlowResult {
  const { edges, routes, sources, slots } = graph
  const edge = edges.find(e => e.id === edit.edgeId)
  if (edit.edgeId && !edge) throw new Error('连线已变化，请重新选择。')
  if (edge?.readonly) throw new Error('这条路径由原程序控制，请打开源码。')
  const route = edge && routes.get(edge.id)
  const sourceId = edit.sourceId ?? edge?.sourceId
  const from = sources.find(s => s.id === sourceId)
  const moved = !!edge && sourceId !== edge.sourceId
  const remove = !!edit.remove
  if (remove && edge && !edge.canRemove) throw new Error('请在原件中调整组合动作。')
  if (moved && !edge.canMove || edit.copy && !edge?.canCopy) throw new Error('请在原件中调整组合动作。')
  if (edit.copy && !moved) throw new Error('请选择复制到的另一个对象。')
  if (remove && !edge || !remove && !route?.jump && (!from || from.from !== edit.from)) throw new Error('请重新选择触发对象。')
  const changedTarget = !!edit.to || !!edit.cameraId || !!edit.stateId || !!edit.back
  const back = changedTarget ? edit.back : edge?.back
  const cameraId = changedTarget ? edit.cameraId : edge?.cameraId
  const camera = project.canvas.cameras.find(c => c.id === cameraId)
  const stateId = changedTarget ? edit.stateId : edge?.stateId
  const state = project.canvas.states.find(s => s.id === stateId)
  const pageId = changedTarget ? edit.to ?? camera?.pageId ?? state?.pageId : edge?.to
  const disabled = edit.disabled ?? route?.disabled
  const changedTrigger = !!edit.trigger && edit.trigger !== edge?.trigger
  if (!remove) {
    if (!back && !project.deck.pages.some(p => p.id === pageId)) throw new Error('请选择目标页。')
    if (cameraId && (!camera || camera.pageId !== pageId)) throw new Error('镜头不属于目标页。')
    if (stateId && (!state || state.pageId !== pageId || cameraId || !moved && edge?.canState === false))
      throw new Error('请选择目标页中的状态。已有程序入口请在原件中调整。')
    if (back && (cameraId || pageId)) throw new Error('返回来处不能同时指定固定目标。')
    if (back && edge?.canBack === false || cameraId && edge?.canCamera === false && cameraId !== edge.cameraId)
      throw new Error('请在原件中调整此动作的目标。')
    if (!moved && (changedTrigger && edge?.canTrigger === false || disabled !== route?.disabled && edge?.canDisable === false))
      throw new Error('请在原件中调整这段触发逻辑。')
  }
  const operations: Operations = []
  const drafts = new Map<string, string>()
  const original = (path: string) => {
    const text = drafts.get(path) ?? project.files[path]
    if (typeof text !== 'string') throw new Error('找不到原件 ' + path)
    return text
  }
  // The project retains an existing disabled flag when it is absent from a patch.
  const destination = { ...(back ? { back: true } : { pageId, ...(cameraId && { cameraId }), ...(stateId && { stateId }) }),
    ...((disabled || !moved && route?.disabled) && { disabled }) }
  const carried = edge?.kind === 'element' || edge?.kind === 'block' ? edge.trigger : undefined
  function placement(source: FlowSource, clear: boolean) {
    const { from, blockId, outlet } = source
    if (outlet) operations.push({ op: 'outlet.set', pageId: from, blockId, id: outlet, target: clear ? null : destination })
    else if (blockId) {
      const block = project.canvas.blocks.find(b => b.id === blockId)!
      const prior = block.onClick
      const kind = clear ? prior?.trigger ?? 'click' : edit.trigger ?? carried ?? prior?.trigger ?? 'click'
      const trigger = placementTriggers(block.path).find(t => t === kind)
      if (!trigger) throw new Error('请为此放置选择支持的触发方式。')
      const dropBlockId = clear ? prior?.dropBlockId : edit.dropBlockId ?? edge?.dropBlockId ?? prior?.dropBlockId
      if (trigger === 'drop') {
        const drop = project.canvas.blocks.find(b => b.id === dropBlockId)
        if (!drop || !canDropPlacement(project, block, drop)) throw new Error('请选择该图片所在页面都可用的拖入目标。')
      }
      const effects = { ...(prior?.emphasis && { emphasis: prior.emphasis }),
        ...(trigger !== 'click' && { trigger }), ...(trigger === 'drop' && { dropBlockId }) }
      const onClick = clear ? prior?.emphasis ? { ...effects, ...(prior.disabled && { disabled: true }) } : null
        : { ...destination, ...effects }
      operations.push({ op: 'block.update', blockId, patch: { onClick } })
    }
  }
  function selector(source: FlowSource) {
    if (source.tag === 'body') return 'body'
    const text = original(source.path)
    const start = flowElements(text)[slots.get(source.id)!]?.address?.from
    if (start === undefined) throw new Error('触发对象已改变，请重新选择。')
    const result = glxGestureSelector(text, start)
    drafts.set(source.path, result.source)
    return result.selector
  }
  function attach(source: FlowSource) {
    const { path } = source
    const other = edges.filter(e => e.sourceId === source.id && e.id !== edge?.id)
    if (source.kind !== 'element') {
      if (other.length && (!edge || moved)) throw new Error('这个对象已有去向，请直接改接已有连线。')
      return placement(source, false)
    }
    const site = route?.site
    const kind = edit.trigger ?? carried ?? 'click'
    if ((!edge || moved || changedTrigger) && (source.computed?.includes(kind) || existingResponse(edges, source, kind, edge?.id)))
      throw new Error('这个触发已有动作，请编辑已有连线或在互动中添加分支。')
    if (route?.program?.write) {
      if (edge?.program === 'camera' && !cameraId) throw new Error('请选择目标镜头。')
      const target = !changedTarget || cameraId && cameraId === edge?.cameraId ? undefined : cameraId || pageId
      drafts.set(path, route.program.write({ target, threshold: edit.threshold, waitMs: edit.waitMs }))
      return
    }
    if (route?.original && !moved && kind === 'click' && !back && !disabled && (!cameraId || !route.original.node.attributes.onclick)) {
      drafts.set(path, attributes(original(path), route.original, pageId!, cameraId, stateId))
      return
    }
    if (route?.original && !moved) drafts.set(path, attributes(original(path), route.original, ''))
    const previous = site?.gesture
    const next: GlxGesture = previous ? structuredClone(previous) :
      { selector: '', trigger: { kind: 'click' }, branches: [{ actions: [] }] }
    if (!previous || moved) next.selector = selector(source)
    if (!previous || changedTrigger || moved || edit.targetId || edit.target || edit.name || edit.seconds !== undefined) {
      const drop = edit.targetId && sources.find(s => s.id === edit.targetId)
      if (edit.targetId && (!drop || drop.kind !== 'element' || drop.path !== path || drop.blockId !== source.blockId))
        throw new Error('请在同一原件内选择拖入目标。')
      next.trigger = trigger(kind, edit, previous?.trigger, drop ? selector(drop) : undefined)
    }
    const actions = next.branches[site?.branch ?? 0].actions, i = site?.index ?? 0
    const action: GlxAction = { ...actions[i], kind: back ? 'back' : cameraId ? 'camera' : stateId ? 'state' : 'page' }
    if (back) delete action.target
    else action.target = cameraId || stateId || pageId
    if (disabled) action.disabled = true
    else {
      delete action.disabled
      if (next.enabled === false) delete next.enabled
    }
    actions[i] = action
    drafts.set(path, writeGlxGesture(original(path), next, moved ? undefined : previous))
  }
  if (route?.jump) {
    operations.push({ op: 'page.update', pageId: edge!.from, patch: { nextPageId: remove ? null : pageId } })
  } else {
    if (edge && (remove || moved && !edit.copy)) {
      if (route?.site) drafts.set(edge.path, removeAction(original(edge.path), route.site))
      else if (route?.original) drafts.set(edge.path, attributes(original(edge.path), route.original, ''))
      else placement(edge, true)
    }
    if (!remove) attach(from!)
  }
  const changes = [...drafts].map(([path, after]) => ({ path, before: project.files[path] as string, after }))
    .filter(change => change.before !== change.after)
  return { operations, sourceId: remove ? undefined : sourceId, ...(changes.length && { changes }) }
}
