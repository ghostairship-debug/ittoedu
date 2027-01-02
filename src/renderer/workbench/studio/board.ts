import { z } from 'zod'
import { isStudioFile, studioLabels, studioLevels, studioBoardPlanSchema, studioNodeSchema, type StudioKind, type StudioNode, type StudioPlan } from '../../../shared/workbench/studioPlan'

export const position = z.object({ x: z.number().finite().min(0).max(60000), y: z.number().finite().min(0).max(60000) }).strict()
export type Point = z.infer<typeof position>
// An empty draft can be saved and reopened. Library entries and executable plans still require a node.
const draftPlan = studioBoardPlanSchema.extend({ nodes: z.array(studioNodeSchema).max(100) })
export const boardSchema = z.object({ version: z.literal(1), plan: draftPlan,
  positions: z.record(z.string().regex(/^n[\w-]{1,64}$/), position) }).strict()
export type Board = z.infer<typeof boardSchema>
export const collectionSchema = z.object({ active: z.string(), items: z.array(z.object({ id: z.string(), board: boardSchema })).min(1) })
export type StudioCollection = z.infer<typeof collectionSchema>
export function readBoard(value: unknown): Board {
  const data = boardSchema.parse(value)
  studioLevels(data.plan.nodes)
  return { ...data, positions: { ...arrange(data.plan.nodes), ...data.positions } }
}
export function arrange(nodes: StudioNode[]) {
  const levels = studioLevels(nodes), counts = new Map<number, number>()
  for (const depth of levels.values()) counts.set(depth, (counts.get(depth) ?? 0) + 1)
  const max = Math.max(...counts.values()), rows = new Map<number, number>()
  return Object.fromEntries(nodes.map(node => {
    const depth = levels.get(node.id)!, row = rows.get(depth) ?? 0
    rows.set(depth, row + 1)
    return [node.id, { x: 38 + depth * 294, y: 52 + (row + (max - counts.get(depth)!) / 2) * 176 }]
  })) as Record<string, Point>
}
export function makeBoard(plan: StudioPlan): Board {
  const { delivery, nodes, ...header } = plan
  // A fresh review must issue its own delivery key. Preserve the actual selected outputs.
  const editable = nodes.map(({ materialHandoff, ...node }) =>
    delivery && isStudioFile(node.kind) ? { ...node, deliver: delivery.nodes.includes(node.id) } : node)
  return { version: 1, plan: { ...header, nodes: editable }, positions: arrange(nodes) }
}

/** A changed fragment can no longer stand for the published version upstream. */
export function forgetEditedOrigins(before: Board, after: Board): Board {
  if (before.plan === after.plan || !after.plan.nodes.some(n => n.origin)) return after
  const old = new Map(before.plan.nodes.map(n => [n.id, n]))
  const changed = new Set<string>()
  for (const n of after.plan.nodes) {
    const prev = old.get(n.id)
    if (prev && (before.plan.brief !== after.plan.brief || n.task !== prev.task || n.kind !== prev.kind ||
      n.context !== prev.context || JSON.stringify(n.author) !== JSON.stringify(prev.author) || n.singlePass !== prev.singlePass ||
      n.inputNeeds?.join() !== prev.inputNeeds?.join() || n.needs.join() !== prev.needs.join())) changed.add(n.id)
  }
  if (!changed.size) return after
  const levels = studioLevels(after.plan.nodes)
  for (const n of [...after.plan.nodes].sort((a, b) => levels.get(a.id)! - levels.get(b.id)!))
    if (n.needs.some(source => changed.has(source))) changed.add(n.id)
  return { ...after, plan: { ...after.plan, nodes: after.plan.nodes.map(n => changed.has(n.id) ? { ...n, origin: undefined } : n) } }
}
const nodeId = () => 'n' + crypto.randomUUID().slice(0, 12)
export function makeNode(kind: StudioKind, task = '', needs: string[] = [], label = studioLabels[kind]): StudioNode {
  return { id: nodeId(), kind, label, task, needs,
    ...(kind === 'html' || kind === 'worker' ? { singlePass: true } : {}) }
}
export function researchPlan(entries: string[], brief = ''): Board {
  const terms = Array.from(new Set(entries.map(value => value.trim()).filter(Boolean)))
  if (!terms.length || terms.length > 99) throw new Error('请输入 1 至 99 个不同的查询，每行一个')
  if (terms.some(text => text.length > 16000)) throw new Error('每条查询最多 16000 字符')
  const inputs = terms.map((text, i) => /^https?:\/\/\S+$/i.test(text)
    ? makeNode('webpage', text, [], '阅读 ' + (i + 1))
    : makeNode('search', text, [], '检索 ' + (i + 1)))
  return makeBoard({ name: '并行调研', brief, nodes: [...inputs,
    { ...makeNode('worker', '完整阅读上游结果，若交接摘要被截断，用 file.read 读取所附任务文件并按 nextCursor 续读。用 web.open 核实关键来源，按主题比较证据和分歧。列出可追溯的原始链接、发布日期及尚未核实的判断。', inputs.map(node => node.id), '核对与汇总'), singlePass: undefined }] })
}

/** Use canvas order before filtering the inputs of any one node. Names can be blank or shared by copies. */
export function studioNodeLabels(nodes: readonly StudioNode[]) {
  return new Map(nodes.map((node, index) => {
    const number = String(index + 1).padStart(2, '0')
    const label = node.label.trim() || '未命名节点'
    return [node.id, { number, label, title: `${number} · ${label}` }]
  }))
}

export function blankBoard(): Board {
  return makeBoard({ name: '新工作流', brief: '', nodes: [] })
}

function withNeeds(node: StudioNode, needs: string[], added?: string) {
  return {
    ...node, needs,
    ...(node.inputNeeds && {
      inputNeeds: added
        ? [...new Set([...node.inputNeeds.filter(id => needs.includes(id)), added])]
        : node.inputNeeds.filter(id => needs.includes(id)),
    }),
  }
}

export function connect(board: Board, from: string, to: string): Board {
  const nodes = board.plan.nodes.map(node => {
    if (node.id !== to) return node
    const removing = node.needs.includes(from)
    return withNeeds(node, removing ? node.needs.filter(id => id !== from) : [...node.needs, from], removing ? undefined : from)
  })
  studioLevels(nodes)
  return { ...board, plan: { ...board.plan, nodes } }
}

export function setInputNeed(board: Board, from: string, to: string, receive: boolean): Board {
  const nodes = board.plan.nodes.map(node => {
    if (node.id !== to || !node.needs.includes(from)) return node
    const current = node.inputNeeds ?? node.needs
    const next = receive ? [...new Set([...current, from])] : current.filter(id => id !== from)
    const inputNeeds = next.length === node.needs.length && node.needs.every(id => next.includes(id)) ? undefined : next
    return { ...node, inputNeeds }
  })
  return { ...board, plan: { ...board.plan, nodes } }
}

export type BoardSelection = string[] | { from: string; to: string }

export function removeSelection(board: Board, selection: BoardSelection): Board {
  if (!Array.isArray(selection)) {
    const nodes = board.plan.nodes.map(node => node.id !== selection.to ? node :
      withNeeds(node, node.needs.filter(id => id !== selection.from)))
    return { ...board, plan: { ...board.plan, nodes } }
  }
  const removed = new Set(selection)
  const positions = { ...board.positions }
  for (const id of removed) delete positions[id]
  const nodes = board.plan.nodes.filter(node => !removed.has(node.id))
    .map(node => withNeeds(node, node.needs.filter(value => !removed.has(value))))
  return { ...board, positions, plan: { ...board.plan, nodes } }
}

/** Keep internal connections in the copy, leaving the rest of the flow untouched. */
export function copyNodes(board: Board, chosen: StudioNode[]) {
  if (board.plan.nodes.length + chosen.length > 100) throw new Error('复制后将超过 100 个节点，请减少选中的节点。')
  const ids = new Map(chosen.map(node => [node.id, nodeId()]))
  const positions = { ...board.positions }
  const offset = Math.max(...Object.values(positions).map(p => p.y)) + 162 - Math.min(...chosen.map(n => positions[n.id].y))
  const copies = chosen.map(node => {
    const id = ids.get(node.id)!, { x, y } = positions[node.id]
    positions[id] = { x, y: Math.min(60000, y + offset) }
    const remap = (edges: string[]) => edges.flatMap(source => ids.get(source) ?? [])
    return { ...node, id, origin: undefined, needs: remap(node.needs), ...(node.inputNeeds && { inputNeeds: remap(node.inputNeeds) }) }
  })
  return { board: { ...board, positions, plan: { ...board.plan, nodes: [...board.plan.nodes, ...copies] } }, ids: [...ids.values()] }
}

/** Neighbours explain what flows into and out of the selection, without sending their task text. */
export function workflowItems(plan: StudioPlan, chosen: StudioNode[]) {
  if (!chosen.length) return []
  const byId = new Map(plan.nodes.map((node, index) => [node.id, {
    number: index + 1, label: node.label, type: studioLabels[node.kind], selected: chosen.includes(node),
  }]))
  return chosen.map(node => ({
    id: node.id, label: node.label || studioLabels[node.kind], values: { label: node.label, task: node.task },
    context: { number: plan.nodes.indexOf(node) + 1, type: studioLabels[node.kind],
      upstream: node.needs.map(id => byId.get(id)), downstream: plan.nodes.filter(n => n.needs.includes(node.id)).map(n => byId.get(n.id)) },
  }))
}
