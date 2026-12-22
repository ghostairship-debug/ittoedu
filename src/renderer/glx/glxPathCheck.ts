import { blockVisibleForReader, blocksForPage, entryPage, visualFrame, type ProjectData } from '../../core/v2/guolingProject'
import { usesToc } from '../../core/v2/chapterOperations'
import { flowGraph, type FlowEdge } from './glxFlowSource'

export type GlxTrailStep = {
  from: string
  to: string
  input?: string
  edgeId?: string
  blockId?: string
  outlet?: string
  selector?: string
  trigger?: string
  placement?: boolean
  label?: string
  cameraId?: string
  issue?: string
}

export type CheckLine = {
  pageId: string
  edgeId?: string
  blockId?: string
  title: string
  detail: string
}

type Links = Map<string, Set<string>>

function walk(start: string, links: Links, controls: Set<string>) {
  const result = new Set([start, ...controls])
  for (const page of result) for (const destination of links.get(page) ?? []) result.add(destination)
  return result
}

// Find loops in the authored graph only. Reader controls can provide a way out,
// but adding their links here would turn every paged book into a loop.
function cycles(links: Links) {
  const seen = new Set<string>(), order: string[] = [], reverse: Links = new Map()
  for (const [page, targets] of links) for (const to of targets) {
    if (!reverse.has(to)) reverse.set(to, new Set())
    reverse.get(to)!.add(page)
  }
  for (const page of links.keys()) {
    const stack = [{ id: page, finish: false }]
    while (stack.length) {
      const { id, finish } = stack.pop()!
      if (finish) { order.push(id); continue }
      if (seen.has(id)) continue
      seen.add(id)
      stack.push({ id, finish: true })
      for (const to of links.get(id) ?? []) if (!seen.has(to)) stack.push({ id: to, finish: false })
    }
  }
  const loops: Set<string>[] = []
  for (const id of order.reverse()) {
    if (!seen.delete(id)) continue
    const loop = new Set([id])
    for (const page of loop) for (const from of reverse.get(page) ?? []) if (seen.delete(from)) loop.add(from)
    if (loop.size > 1 || links.get(id)?.has(id)) loops.push(loop)
  }
  return loops
}

export function pathEvidence(project: ProjectData) {
  const { edges, sources } = flowGraph(project)
  const connected = new Set(edges.map(e => e.sourceId))
  const outlets = sources.filter(source => source.kind === 'outlet' && !connected.has(source.id))
  return { edges, outlets }
}

function inputLabel(input?: string) {
  switch (input) {
    case 'touch': return '触摸'
    case 'mouse': return '鼠标'
    case 'pen': return '触控笔'
    case 'keyboard': return '键盘'
    default: return '输入方式未记录'
  }
}
const pointer = (s: GlxTrailStep) => ['touch', 'mouse', 'pen'].includes(s.input ?? '')
const sameGesture = (trigger: string, event?: string) => trigger === event ||
  event === 'pointerup' && (trigger === 'drop' || trigger.startsWith('swipe-')) ||
  event === 'pointermove' && trigger === 'drag' ||
  trigger === 'keyboard' && (event === 'keydown' || event === 'keyup' || event === 'keypress')

export function checkGlxPaths(project: ProjectData, evidence: ReturnType<typeof pathEvidence>,
  start = entryPage(project).id, goal = '', trail: readonly GlxTrailStep[] = []) {
  const { edges, outlets } = evidence
  const { deck, canvas } = project
  const names = new Map(deck.pages.map((p, i) => [p.id, (i + 1) + ' · ' + p.title]))
  const page = (id: string) => names.get(id) ?? id
  const issues: CheckLine[] = [], review: CheckLine[] = [], records: CheckLine[] = [], notes: CheckLine[] = []
  const graph: Links = new Map(), withKeys: Links = new Map()
  const controls = new Set<string>()
  if (deck.navigation !== 'authored' || usesToc(deck)) for (const id of names.keys()) controls.add(id)
  if (deck.showControls !== false) for (const item of [...canvas.cameras, ...canvas.states]) controls.add(item.pageId)
  if (controls.size && names.size > 1) notes.push({ pageId: start, title: '保留作品已启用的读者控件',
    detail: '已计入读者翻页、目录或镜头等已有入口。作者试运行工具不计入，请在导出网页上核对。' })

  const successful = new Map<string, GlxTrailStep>()
  const attempted = new Map<string, GlxTrailStep>()
  const byId = new Map(edges.map(edge => [edge.id, edge]))
  for (const step of trail) {
    const found = step.edgeId && byId.get(step.edgeId)
    const candidates = found ? [found] : step.edgeId ? [] : edges.filter(e =>
      e.blockId === step.blockId && (step.outlet ? e.outlet === step.outlet :
        step.placement ? e.kind === 'block' : step.selector && e.selector === step.selector &&
          sameGesture(e.trigger, step.trigger)))
    const matches = candidates.filter(edge => !edge.disabled && edge.from === step.from && (step.issue || edge.back ||
      (edge.to === step.to && edge.cameraId === step.cameraId)))
    const matched = matches.length === 1 ? matches[0] : undefined
    if (matched) {
      attempted.set(matched.id, step)
      if (!step.issue && pointer(step) && matched.trigger !== 'keyboard') successful.set(matched.id, step)
      if (step.issue) successful.delete(matched.id)
    }
    const record = { pageId: step.from, edgeId: matched?.id, blockId: matched?.blockId ?? step.blockId,
      title: page(step.from) + (step.issue ? ' · 未完成' : ' → ' + page(step.to)),
      detail: [inputLabel(step.input), matched?.triggerLabel, step.label || matched?.source || step.selector, step.issue,
        !matched && '未对应到具体连线'].filter(Boolean).join(' · ') }
    records.push(record)
    if (!matched && step.issue) issues.push(record)
  }

  const byPage = new Map<string, FlowEdge[]>()
  for (const p of deck.pages) {
    graph.set(p.id, new Set())
    withKeys.set(p.id, new Set())
    byPage.set(p.id, [])
  }
  for (const edge of edges) {
    if (edge.disabled) continue
    byPage.get(edge.from)?.push(edge)
    if (edge.broken || !edge.to || !names.has(edge.to) || edge.back || edge.to === edge.from && edge.cameraId) continue
    withKeys.get(edge.from)?.add(edge.to)
    if (edge.trigger !== 'keyboard') graph.get(edge.from)?.add(edge.to)
  }
  const possible = walk(start, graph, controls)
  const includingKeys = walk(start, withKeys, controls)
  const placements = new Map<string, ReturnType<typeof blocksForPage>>()
  function checkHit(edge: FlowEdge) {
    if (!edge.blockId) return ''
    if (!placements.has(edge.from)) placements.set(edge.from, blocksForPage(project, edge.from))
    const blocks = placements.get(edge.from)!
    const index = blocks.findIndex(block => block.id === edge.blockId)
    const source = blocks[index]
    if (!source) return '当前页未找到这个放置。'
    const initial = canvas.states.find(s => s.pageId === edge.from && s.initial)
    if (!blockVisibleForReader(source, initial) || source.opacity === 0) return '入口画面中对象不可见，请试走显示后的分支。'
    const rect = visualFrame(source)
    const covered = blocks.slice(index + 1).some(block => {
      if (!blockVisibleForReader(block, initial)) return false
      const top = visualFrame(block)
      return top.x <= rect.x && top.y <= rect.y && top.x + top.w >= rect.x + rect.w && top.y + top.h >= rect.y + rect.h
    })
    return covered ? '上层边框覆盖整个对象，请实测触摸能否命中。' : ''
  }

  for (const edge of edges) {
    const { from, to, trigger, blockId, id } = edge
    const target = edge.back ? '实际来处' : edge.cameraId ? canvas.cameras.find(c => c.id === edge.cameraId)?.name
      : to && page(to)
    const title = page(from) + ' / ' + edge.source + ' · ' + edge.triggerLabel + (target ? ' → ' + target : '')
    const line = (detail: string) => ({ pageId: from, edgeId: id, blockId, title, detail })
    if (edge.disabled) { notes.push(line('作者已停用，此操作不计入路径。')); continue }
    if (edge.broken || to && !names.has(to)) { issues.push(line(edge.issue || '目标页面已移除。')); continue }
    if (edge.back && from === start) { issues.push(line('从这里直接开始时没有来处。请从前一页进入，再验证返回。')); continue }
    const last = attempted.get(id)
    if (last?.issue) { issues.push(line('上次未完成 · ' + last.issue + '。请重试。')); continue }
    if (successful.has(id)) continue
    if (trigger === 'keyboard') {
      const only = to && includingKeys.has(to) && !possible.has(to)
      const list = only ? issues : review
      list.push(line(only ? '已知路径只靠键盘，需为同一任务设计可触摸操作。'
        : '键盘触发。请核对同一条件和任务是否有触摸操作。'))
      continue
    }
    const risk = checkHit(edge)
    const detail = risk || edge.issue || (edge.back ? '取决于实际来处，需从起点进入再返回。'
      : trigger === 'program' || trigger === 'outlet' ? '程序出口，需验证实际触发条件与去向。'
      : !to ? '去向尚不能确定。请按作品设计实走。'
      : '需实走，检查触摸、遮挡和实际结果。')
    review.push(line(detail))
  }
  for (const source of outlets) review.push({ pageId: source.from, blockId: source.blockId,
    title: page(source.from) + ' / ' + source.source, detail: '出口尚未接线。如果作品需要跳转，请指定目标。' })
  for (const p of deck.pages) {
    if (!possible.has(p.id)) {
      if (!includingKeys.has(p.id)) review.push({ pageId: p.id, title: page(p.id), detail: '从所选起点未找到已知入口。独立页可保留，请核对程序路径。' })
    } else if (!byPage.get(p.id)?.length && !controls.size) {
      notes.push({ pageId: p.id, title: page(p.id) + (goal === p.id ? ' · 指定终点' : ' · 可作终点'),
        detail: '未发现启用的跨页动作。可以在此结束，无需添加导航。' })
    }
  }
  for (const loop of cycles(graph)) {
    const pages = [...loop], id = pages[0]
    if (!possible.has(id)) continue
    const exit = pages.some(p => [...graph.get(p)!].some(to => !loop.has(to))) || [...controls].some(c => !loop.has(c))
    const back = pages.some(p => byPage.get(p)?.some(e => e.back))
    notes.push({ pageId: id, title: '回路 · ' + pages.map(page).join('、'),
      detail: exit ? '有已知出口，请试走退出操作。' : back ? '有返回动作，能否离开取决于实际来处。'
        : '未找到无键盘出口。允许循环探索，请核对是否需要离开。' })
  }
  if (goal && goal !== start && !possible.has(goal)) {
    const keyboard = includingKeys.has(goal)
    const list = keyboard ? issues : review
    list.unshift({ pageId: goal, title: '指定终点 · ' + page(goal), detail: keyboard
      ? '从指定起点只找到依赖键盘的路线。' : '未找到已知路线，需检查断点或实走程序分支。' })
  }
  return { issues, review, records, notes, possible, successful, page }
}
