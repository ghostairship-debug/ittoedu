import { z } from 'zod'
import { studioLabels, studioLevels, studioBoardPlanSchema, studioNodeSchema, type StudioKind, type StudioNode, type StudioPlan } from '../../../shared/workbench/studioPlan'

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
  return { version: 1, plan, positions: arrange(plan.nodes) }
}

/** A changed fragment can no longer stand for the published version upstream. */
export function forgetEditedOrigins(before: Board, after: Board): Board {
  if (before.plan === after.plan || !after.plan.nodes.some(n => n.origin)) return after
  const old = new Map(before.plan.nodes.map(n => [n.id, n]))
  const changed = new Set<string>()
  for (const n of after.plan.nodes) {
    const prev = old.get(n.id)
    if (prev && (before.plan.brief !== after.plan.brief || n.task !== prev.task || n.kind !== prev.kind ||
      n.context !== prev.context || n.singlePass !== prev.singlePass || n.needs.join() !== prev.needs.join())) changed.add(n.id)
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
export function template(kind: 'blank' | 'research' | 'visual' | 'story' | 'data' | 'app' | 'report'): Board {
  if (kind === 'research') return researchPlan(['城市屋顶花园 降温效果 实地研究', '屋顶花园 维护成本 城市案例'])
  if (kind === 'report') {
    const board = researchPlan(['可重复使用包装 循环次数 生命周期评估', '循环包装 回收物流 试点 成本'], '对比包装回收试点，标明地区、时间和样本口径，未知数字不要估算。')
    const join = board.plan.nodes.at(-1)!
    return makeBoard({ ...board.plan, name: '调研、报告与演示', nodes: [...board.plan.nodes,
      makeNode('docx', '依据核查结论编写含引文、数据表和建议的研究简报，逐项标注来源。', [join.id], '研究简报'),
      makeNode('pptx', '用五页可编辑幻灯片向决策人说明结论、代价与试点方案，附来源。', [join.id], '决策演示')] })
  }
  if (kind === 'app') {
    const spec = makeNode('worker', '定义核心操作、状态转换、空状态与数据保存方式。给出三条可执行的验收步骤。', [], '交互设计')
    const app = { ...makeNode('html', '按上游规格制作响应式单文件 Web 应用，包含键盘操作，离线可用。', [spec.id], '开发应用'), deliver: true }
    const check = makeNode('worker', '核对规格与上游 HTML 候选，逐条检查验收步骤。区分实测与仅阅读代码的判断，给出问题所在和改法。', [spec.id, app.id], '独立复核')
    return makeBoard({ name: '轻应用开发与复核', brief: '做一个专注计时器，可以暂停、重置、修改时长并查看本机历史记录。', nodes: [spec, app, check] })
  }
  if (kind === 'blank') return makeBoard({ name: '新工作流', brief: '', nodes: [] })
  if (kind === 'visual') {
    const key = makeNode('image', '雨后的小城，浅灰石桥，水面有一艘暖黄色小船。安静的水彩插画。', [], '确定主视觉')
    return makeBoard({ name: '同一场景的多版构图', brief: '保留船的形状和配色，不添加文字。', nodes: [key,
      makeNode('image', '保留原作的主体，改成清晨的横版全景。', [key.id], '清晨 · 横版'),
      makeNode('image', '拉近镜头，改成黄昏的竖版海报，顶部留白。', [key.id], '黄昏 · 竖版')] })
  }
  if (kind === 'story') {
    const a = makeNode('worker', '为读者设计清楚的叙事线和三个关键场景。给出每个场景的主张与画面建议。', [], '内容策划')
    return makeBoard({ name: '一次策划，多端呈现', brief: '向初中生解释为什么会有四季。', nodes: [a,
      makeNode('html', '根据上游策划制作能拖动季节滑块的单文件互动页面，离线运行。', [a.id]),
      makeNode('pptx', '把上游策划变成五页课堂演示，正文和图示可编辑。', [a.id]),
      makeNode('docx', '配套一份包含思考题和参考答案的可编辑讲义。', [a.id])] })
  }
  const b = makeNode('worker', '核实共同要求中的原始数据与字段，说明缺失项和重复项，列出可验证的明细和合计。', [], '清理与核查')
  return makeBoard({ name: '数据分析', brief: '按月汇总销售变化。以下是演示数据，请在成果中注明。\n日期,品类,销售额\n2026-01-03,书籍,320\n2026-01-08,文具,150\n2026-02-15,书籍,480\n2026-02-19,文具,180', nodes: [b,
    makeNode('xlsx', '将上游数据整理成明细和月度汇总，保留可重算的公式，加入趋势图。', [b.id])] })
}

export function connect(board: Board, from: string, to: string): Board {
  const nodes = board.plan.nodes.map(node => node.id !== to ? node : { ...node,
    needs: node.needs.includes(from) ? node.needs.filter(id => id !== from) : [...node.needs, from] })
  studioLevels(nodes)
  return { ...board, plan: { ...board.plan, nodes } }
}

export type BoardSelection = string[] | { from: string; to: string }

export function removeSelection(board: Board, selection: BoardSelection): Board {
  if (!Array.isArray(selection)) {
    const nodes = board.plan.nodes.map(node => node.id !== selection.to ? node :
      { ...node, needs: node.needs.filter(id => id !== selection.from) })
    return { ...board, plan: { ...board.plan, nodes } }
  }
  const removed = new Set(selection)
  const positions = { ...board.positions }
  for (const id of removed) delete positions[id]
  const nodes = board.plan.nodes.filter(node => !removed.has(node.id))
    .map(node => ({ ...node, needs: node.needs.filter(value => !removed.has(value)) }))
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
    return { ...node, id, origin: undefined, needs: node.needs.filter(source => ids.has(source)).map(source => ids.get(source)!) }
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
