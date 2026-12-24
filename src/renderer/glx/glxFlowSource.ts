import { blocksForPage, entryPage, type ProjectData } from '../../core/v2/guolingProject'
import { canClickPlacement } from '../../shared/workbench/glxPlacementAction'
import { svgRegions } from '../../core/delivery/svgLayers'
import { inspectFlowHtml, type FlowItem, type Route } from '../../core/v2/glxFlowHtml'
import { placementTriggers, writeFlow } from './glxFlowWrite'
import type { Operations, RailChange } from './glxPageOperations'

export type FlowSource = {
  id: string; from: string; source: string; kind: 'element' | 'block' | 'outlet' | 'program'
  path: string; blockId?: string; shared: number; start?: number; selector?: string; outlet?: string
  tag?: string; sourceSlot?: number; issue?: string; canBack?: boolean; canCamera?: boolean; canState?: boolean
  computed?: string[]; parents?: string[]
}
type TriggerOptions = { target?: string; seconds?: number; name?: string; dropBlockId?: string; threshold?: number; waitMs?: number }
export type FlowEdge = FlowSource & TriggerOptions & {
  sourceId: string; trigger: string; triggerLabel: string; to?: string; cameraId?: string; back?: boolean
  stateId?: string; branch?: number; action?: number; effect?: string
  disabled?: boolean; relative?: number; readonly?: boolean; broken?: boolean
  canDisable?: boolean; canMove?: boolean; canTrigger?: boolean; canCopy?: boolean; canRemove?: boolean
  program?: 'go' | 'camera'; condition?: string; sharedThreshold?: boolean
}
export type FlowEdit = TriggerOptions & {
  from: string; sourceId?: string; edgeId?: string; trigger?: string; targetId?: string
  to?: string; cameraId?: string; stateId?: string; back?: boolean; disabled?: boolean; copy?: boolean; remove?: boolean
}
export type FlowResult = { operations: Operations; changes?: RailChange[]; sourceId?: string }

const names: Record<string, string> = {
  click: '单击', dblclick: '双击', 'swipe-left': '向左滑动', 'swipe-right': '向右滑动',
  'swipe-up': '向上滑动', 'swipe-down': '向下滑动', drop: '拖入', drag: '拖动', enter: '进入页面',
  time: '播放到', ended: '播放结束', animationend: '动画结束', event: '自定义事件',
  keyboard: '键盘', program: '程序调用', outlet: '触发出口', jump: '固定跳转', state: '进入状态',
}
export function flowTriggers(source: FlowSource | FlowEdge) {
  if ('trigger' in source && !source.canTrigger) return [{ value: source.trigger, label: source.triggerLabel }]
  const values = source.kind === 'block' ? placementTriggers(source.path)
    : source.tag === 'body' ? ['swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'enter', 'state', 'event', 'click']
    : source.kind === 'element'
    ? ['click', 'dblclick', 'swipe-left', 'swipe-right', 'swipe-up', 'swipe-down', 'drop', 'drag', 'enter', 'state',
        ...(['audio', 'video'].includes(source.tag ?? '') ? ['time', 'ended'] : []), 'animationend', 'event']
    : [source.kind === 'outlet' ? 'outlet' : 'trigger' in source ? source.trigger : 'click']
  return values.map(value => ({ value, label: names[value] ?? value }))
}
const label = (r: Route) => (names[r.trigger] ?? r.trigger) +
  (r.target ? ' ' + r.target : r.seconds !== undefined ? ' ' + r.seconds + ' 秒' : r.name ? ' ' + r.name : '')

const effects: Record<string, string> = { show: '显示', hide: '隐藏', toggle: '切换', play: '播放', pause: '暂停', animate: '动画', event: '事件',
  setVariable: '设置变量', addVariable: '增减变量', clearVariable: '清除变量' }
function branchEffect(site: Route['site']) {
  if (!site) return
  const branch = site.gesture.branches[site.branch]
  const reads = branch.when?.filter(c => c.source === 'variable').map(c => '检查变量 ' + c.target) ?? []
  return [...reads,...branch.actions.flatMap(action =>
    !action.disabled && effects[action.kind] ? [effects[action.kind] + ' ' + action.target] : [])].join('、') || undefined
}

export type FlowGraph = {
  sources: FlowSource[]; edges: FlowEdge[]; computed: FlowSource[]; routes: Map<string, Route>; slots: Map<string, number>
}

// Everything is projected from the current manuscript. The graph owns neither
// page order nor a second, independently editable list of connections.
function graph(project: ProjectData, onlyPage?: string): FlowGraph {
  const { deck: { pages }, canvas } = project
  const sources: FlowSource[] = [], edges: FlowEdge[] = [], computed: FlowSource[] = []
  const slots = new Map<string, number>(), routes = new Map<string, Route>()
  const html = new Map<string, FlowItem[]>()
  const counts = new Map<string, number>()
  const uses = new Map<string, number>()
  const placements = pages.map(page => blocksForPage(project, page.id))
  pages.forEach((page, i) => {
    for (const owner of [page, ...placements[i]]) counts.set(owner.path, 1 + (counts.get(owner.path) ?? 0))
    for (const b of placements[i]) uses.set(b.id, 1 + (uses.get(b.id) ?? 0))
  })
  for (const [index, page] of pages.entries()) {
    const from = page.id
    if (onlyPage && from !== onlyPage) continue
    function edge(source: FlowSource, r: Route, n = 0, site = r.site, emphasis?: number) {
      const { trigger, back, relative, target, seconds, name, dropBlockId } = r
      const id = JSON.stringify([source.id, n])
      let to = relative ? pages[index + relative]?.id : r.jump ? page.nextPageId : r.restart ? entryPage(project).id : r.to
      const control = <T extends { id: string; pageId: string; sourceIds?: string[] }>(items: T[], key?: string) =>
        key && (items.find(c => c.pageId === (to ?? from) && c.sourceIds?.includes(key)) ?? items.find(c => c.id === key)) || undefined
      const camera = control(canvas.cameras, r.cameraId)
      const state = control(canvas.states, r.stateId)
      to ??= camera?.pageId ?? state?.pageId
      const entry = trigger === 'state' && canvas.states.find(s => s.pageId === from && (s.id === name || name && s.sourceIds?.includes(name)))
      const broken = !!(r.site && !source.tag || r.cameraId && !camera || r.stateId && !state || trigger === 'state' && !entry || to && !pages.some(p => p.id === to)
        || !to && (relative || r.stateId || r.jump))
      const issue = r.issue || (r.cameraId && !camera ? '镜头已不存在' : r.stateId && !state ? '目标状态已移除'
        : trigger === 'state' && !entry ? '触发状态已移除' : to && !pages.some(p => p.id === to) ? '目标页不存在'
        : !to && !back ? relative ? '已到页序边界' : '未确认实际去向' : undefined)
      const readonly = source.kind === 'program' && !r.jump || source.kind === 'element' && !r.original && !r.site && !r.program
      const single = !r.site || r.site.gesture.branches.length === 1 && r.site.gesture.branches[0].actions.length === 1
      const simple = !readonly && !r.jump && !r.original?.constrained && !r.program
      const canMove = simple && single && !r.site?.gesture.branches[0].when?.length
      const drop = !dropBlockId && target && html.get(source.path)?.find(item => item.selector === target)?.label
      edges.push({ ...source, id, sourceId: source.id, trigger, triggerLabel: label(drop ? { ...r, target: drop } : entry ? { ...r, name: entry.name } : r),
        stateId: state?.id, branch: site?.branch, action: site?.index,
        effect: emphasis ? '强调 ' + emphasis + ' 秒' : branchEffect(site) ?? state?.name,
        to, cameraId: camera?.id ?? r.cameraId, back, disabled: r.inactive || r.disabled, relative, target, seconds, name, issue, readonly, broken,
        canMove, canDisable: simple && !r.inactive && (single || r.site?.gesture.enabled !== false),
        canTrigger: simple && single && (source.kind === 'element' || source.kind === 'block' && placementTriggers(source.path).length > 1),
        dropBlockId, canCopy: canMove, canRemove: canMove || !!r.jump,
        ...(r.program && { program: r.cameraId ? 'camera' as const : 'go' as const, shared: source.shared * (r.program.shared ?? 1),
          condition: r.program.condition, threshold: r.program.threshold, sharedThreshold: r.program.sharedThreshold, waitMs: r.program.waitMs }),
        canState: !readonly && !r.program && !r.jump && (!r.original ||
          !!r.original.node.attributes['data-jump'] && !r.original.node.attributes.onclick),
        canBack: simple, canCamera: simple || r.program?.method === 'camera' })
      routes.set(id, r)
    }
    let jump = false
    for (const owner of [page, ...placements[index]]) {
      const block = 'pageId' in owner ? owner : undefined
      const { path } = owner, blockId = block?.id
      const base = { from, path, blockId, shared: blockId ? uses.get(blockId)! : 1 }
      const key = (kind: string, slot?: string | number) => JSON.stringify([from, blockId, path, kind, slot])
      if (block && canClickPlacement(path)) {
        const item: FlowSource = { ...base, id: key('block'), source: block.name || path.split('/').at(-1)!, kind: 'block' }
        sources.push(item)
        const action = block.onClick
        if (action?.pageId || action?.back) {
          const drop = placements[index].find(b => b.id === action.dropBlockId)
          edge(item, { trigger: action.trigger ?? 'click', to: action.pageId,
            dropBlockId: action.dropBlockId, target: drop?.name || drop?.path.split('/').at(-1),
            cameraId: action.cameraId, stateId: action.stateId, back: action.back, disabled: action.disabled }, 0, undefined, action.emphasis?.seconds)
        }
      }
      const raw = project.files[path]
      if (!html.has(path)) html.set(path, typeof raw === 'string' && /\.html?$/i.test(path) ? inspectFlowHtml(raw, undefined, { path, pages }) : [])
      const outlets = new Map<string, { element: FlowItem; action: Route }[]>()
      const owners = html.get(path)!.filter(item => item.tag && (item.routes.length || item.computed))
      const prefix = block ? (block.name || path.split('/').at(-1) + ' ' + (placements[index].indexOf(block) + 1)) + ' · ' : ''
      for (const element of html.get(path)!) {
        const { slot, start, selector, tag } = element
        const item: FlowSource = { ...base, id: key('element', slot), start, selector, tag, sourceSlot: tag ? slot : undefined,
          shared: counts.get(path)!, source: prefix + element.label,
          kind: tag ? 'element' : 'program', computed: element.computed }
        // Report the authored location once, without promoting an observed
        // destination or descendants of the trigger into separate routes.
        if (element.computed) computed.push({ ...item })
        if (tag) {
          const parents = owners.filter(p => p.start !== undefined && start !== undefined && p.start < start && start < p.end!)
          if (parents.length) {
            item.parents = parents.map(p => key('element', p.slot))
            item.computed = [...element.computed ?? [], ...parents.flatMap(p => p.computed ?? [])]
          }
          sources.push(item)
          slots.set(item.id, slot)
        }
        for (const [n, action] of element.routes.entries()) {
          if (action.outlet) {
            if (!outlets.has(action.outlet)) outlets.set(action.outlet, [])
            outlets.get(action.outlet)!.push({ element, action })
          }
          else if (action.jump) {
            if (!jump) edge({ ...item, kind: 'program', id: key('jump'), shared: 1 }, action)
            jump = true
          } else edge(item, action, n)
        }
      }
      const regions = svgRegions(block, raw, true)
      for (const outlet of new Set([...outlets.keys(), ...(owner.outlets ?? []).map(o => o.id)])) {
        const calls = outlets.get(outlet) ?? []
        const layer = regions.find(r => r.outlet.id === outlet)
        const item: FlowSource = { ...base, id: key('outlet', outlet), outlet, kind: 'outlet',
          source: prefix + (layer ? '图层 ' + layer.label : '出口 ' + outlet + (calls.length > 1 ? '（' + calls.length + ' 处）' : '')),
          start: calls[0]?.element.start }
        sources.push(item)
        const link = owner.outlets?.find(o => o.id === outlet)
        if (!link) continue
        const destination = { to: link.pageId, cameraId: link.cameraId, stateId: link.stateId, back: link.back, disabled: link.disabled }
        if (layer) edge(item, { ...destination, trigger: 'click' })
        else if (!calls.length) edge(item, { ...destination, trigger: 'outlet', issue: '尚未确认程序如何触发此出口' })
        calls.forEach(({ element, action }, n) => edge({ ...item, start: element.start, selector: element.selector,
          sourceSlot: element.tag ? element.slot : undefined,
          source: element.label + ' · ' + item.source }, { ...destination, trigger: action.trigger,
          target: action.target, name: action.name, seconds: action.seconds, inactive: action.disabled,
          issue: action.disabled ? '原件中的触发已停用' : action.issue }, n, action.site))
      }
    }
    if (!jump && page.nextPageId && project.deck.navigation !== 'authored') {
      edge({ from, id: JSON.stringify([from, 'jump']), path: page.path, shared: 1, source: '读者固定跳转', kind: 'program' },
        { trigger: 'jump', jump: true })
    }
  }
  return { sources, edges, computed, slots, routes }
}

export function flowEdges(project: ProjectData): FlowEdge[] {
  return graph(project).edges
}

export function flowGraph(project: ProjectData) {
  const { sources, edges, computed } = graph(project)
  return { sources, edges, computed }
}

export function flowSources(project: ProjectData, pageId: string): FlowSource[] {
  return graph(project, pageId).sources
}

export function flowWrite(project: ProjectData, edit: FlowEdit): FlowResult {
  return writeFlow(project, graph(project), edit)
}
