import { z } from 'zod'
import type { WorkflowLibraryDraft, WorkflowLibraryInput, WorkflowLibraryItem } from './workflowLibrary'
import { isStudioFile, isStudioSource, studioBoardPlanSchema, studioDeliveryIds, studioDeliverySelection, studioKinds, studioLabels,
  studioLevels, type StudioNode, type StudioPlan } from './studioPlan'

const join = (...values: (string | undefined)[]) => values.map(s => s?.trim()).filter(Boolean).join('\n')
const fresh = () => 'n' + crypto.randomUUID().slice(0, 12)
const ref = (item: WorkflowLibraryItem) => item.id + '@' + item.revision

/** Cut edges become typed inputs. A port another node can consume is not a request to save a file. */
export function libraryDraft(plan: StudioPlan, selected?: string[]): WorkflowLibraryDraft {
  const chosen = new Set(selected ?? plan.nodes.map(n => n.id))
  const nodes = plan.nodes.filter(n => chosen.has(n.id))
  if (!nodes.length || chosen.size !== nodes.length) throw new Error('请选择画布中的节点')
  const byId = new Map(plan.nodes.map(n => [n.id, n]))
  const delivery = new Set(plan.delivery?.nodes ?? studioDeliveryIds(plan))
  const inputs = new Map<string, WorkflowLibraryInput>()
  for (const node of nodes) node.needs.forEach((id, position) => {
    if (chosen.has(id)) return
    const source = byId.get(id)
    if (!source) throw new Error('找不到上游节点')
    const input: WorkflowLibraryInput = inputs.get(id) ?? { id, label: source.label, kind: source.kind,
      targets: [], positions: [], ...(source.origin && { source: source.origin }) }
    input.targets.push(node.id)
    input.positions!.push(position)
    inputs.set(id, input)
  })
  const internal = new Set(nodes.flatMap(n => n.needs))
  const external = new Set(plan.nodes.filter(n => !chosen.has(n.id)).flatMap(n => n.needs))
  return {
    aliases: [], enabled: false, favorite: false, replaceBrief: true, inputs: [...inputs.values()],
    outputs: nodes.filter(n => delivery.has(n.id) || external.has(n.id) || !internal.has(n.id)).map(n => n.id),
    plan: {
      name: nodes.length === 1 && nodes.length !== plan.nodes.length ? nodes[0].label : plan.name, brief: plan.brief,
      nodes: nodes.map(({ origin, ...n }) => ({ ...n, needs: n.needs.filter(id => chosen.has(id)),
        ...(isStudioFile(n.kind) && { deliver: delivery.has(n.id) }) })),
    },
  }
}

function instantiate(item: WorkflowLibraryItem, bindings: Map<string, StudioNode>, brief: string,
  nodes = item.plan.nodes, prior?: Map<string, StudioNode>, replacement = brief, intermediate = false) {
  const ids = new Map(nodes.map(n => [n.id, fresh()]))
  return nodes.map(node => {
    const needs = node.needs.map(id => ids.get(id) ?? prior!.get(id)!.id)
    const connections = item.inputs.flatMap(input => {
      const pos = input.targets.indexOf(node.id)
      if (pos < 0) return []
      const source = bindings.get(input.id)
      if (!source || source.kind !== input.kind) throw new Error('需要匹配的上游材料「' + input.label + '」')
      return [{ id: source.id, at: input.positions?.[pos] ?? Infinity }]
    })
    for (const edge of connections.sort((a, b) => a.at - b.at)) needs.splice(edge.at, 0, edge.id)
    const context = join(brief, node.context)
    if (node.task.includes('{{需求}}') && !replacement.trim()) throw new Error('请先填写本次需求')
    return { ...node, id: ids.get(node.id)!, needs, task: node.task.replaceAll('{{需求}}', () => replacement),
      ...(context && !isStudioSource(node.kind) && { context }),
      ...(intermediate && isStudioFile(node.kind) && { deliver: false }),
      origin: { id: item.id, revision: item.revision, node: node.id } }
  })
}

/** Insert a frozen copy into a draft. The origin is descriptive and never resolves an operation. */
export function insertLibraryItem(plan: StudioPlan, item: WorkflowLibraryItem, bindings: Record<string, string>, brief?: string): StudioPlan {
  const source = new Map(plan.nodes.map(n => [n.id, n]))
  const inputs = new Map(Object.entries(bindings).map(([id, sourceId]) => [id, source.get(sourceId)!]))
  const blank = plan.nodes.length === 1 && plan.nodes[0].kind === 'worker' && !plan.nodes[0].task.trim() && !plan.brief.trim()
  const context = brief ?? (item.replaceBrief ? '' : item.plan.brief)
  const nodes = instantiate(item, inputs, blank ? '' : context, item.plan.nodes, undefined, context)
  const merged = blank ? { name: item.plan.name, brief: context, nodes }
    : { name: plan.name, brief: plan.brief, nodes: [...plan.nodes, ...nodes] }
  studioLevels(merged.nodes)
  return studioBoardPlanSchema.parse(merged)
}

const text = z.string().trim().min(1)
export const workflowCompositionSchema = z.object({
  goals: z.array(z.object({ goal: text, kind: z.enum(studioKinds).optional(), use: text.optional() }).strict()).min(1),
  shared: text.optional().describe('仅在成果共用同一来源、要求或核查结论时提供。'),
}).strict()
export type WorkflowComposition = z.infer<typeof workflowCompositionSchema>
type Goal = WorkflowComposition['goals'][number]
type Choice = { use: string; name: string; outputs: string[]; effects: string[] }
type Gap = { goal: string; reason: string; choices?: Choice[] }
type CompositionResult = { status: 'ready'; plan: StudioPlan } | { status: 'choice' | 'unavailable'; gaps: Gap[] }

// Only labels are indexed. The saved task body, material and example are not instructions to the chooser.
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase()
// A Studio default describes a format, not the user's choice of a particular recipe.
const formats = new Set([...studioKinds, ...Object.values(studioLabels)].map(normalize))
const namesMethod = (goal: string, label: string) => {
  const name = normalize(label)
  return !!name && !formats.has(name) && normalize(goal).includes(name)
}
function terms(value: string) {
  return new Set(normalize(value).match(/[a-z0-9]+|[\p{Script=Han}]+/gu)?.flatMap(word =>
    /^[a-z0-9]/.test(word) ? [word] : Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2))))
}

function candidate(item: WorkflowLibraryItem) {
  const files = new Set(studioDeliveryIds(item.plan))
  const products = files.size ? item.plan.nodes.filter(n => files.has(n.id))
    : item.plan.nodes.filter(n => item.outputs.includes(n.id) && !isStudioFile(n.kind))
  const names = [item.plan.name, ...item.aliases].map(normalize).filter(Boolean)
  const keys = terms([...names, ...products.map(n => n.label)].join(' '))
  return { item, products, keys, names }
}
type Candidate = ReturnType<typeof candidate>

/** Collapse copies only when content and wiring agree, including the order of reference images. */
function identity({ item }: Candidate) {
  const ids = new Map(item.plan.nodes.map((node, i) => [node.id, i]))
  const indices = (list: string[]) => list.map(id => ids.get(id))
  return JSON.stringify([item.replaceBrief ? null : item.plan.brief, indices(item.outputs),
    item.inputs.map(({ id, targets, ...rest }) => [rest, indices(targets)]),
    item.plan.nodes.map(({ id, needs, origin, ...node }) => [node, indices(needs)])])
}

function discovery(items: WorkflowLibraryItem[], instruction: string) {
  const catalog = items.map(candidate).filter(c => c.products.length)
  const frequency = new Map<string, number>()
  for (const c of catalog) for (const key of c.keys) frequency.set(key, (frequency.get(key) ?? 0) + 1)
  const original = terms(instruction)
  // Distinct-term BM25. Search each goal independently and interleave original wording.
  const average = catalog.reduce((total, c) => total + c.keys.size, 0) / catalog.length || 1
  const score = (row: Candidate, query: Set<string>) => {
    let sum = 0
    for (const key of query) if (row.keys.has(key))
      sum += Math.log((catalog.length + 1) / (frequency.get(key)! + 0.5))
    return sum / (1.3 + 0.9 * row.keys.size / average)
  }
  const raw = new Map(catalog.map(row => [row, score(row, original)]))
  const identities = new Map<Candidate, string>()
  return (goal: Goal, count: number) => {
    const wanted = normalize(goal.goal), words = terms(wanted)
    const hits = catalog.filter(c => c.products.length === count).map(c => ({
      c, exact: !formats.has(wanted) && c.names.includes(wanted), rank: score(c, words), original: raw.get(c)!,
    })).filter(h => h.exact || h.rank || h.original)
    const primary = hits.filter(h => h.exact || h.rank).sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank)
    const fallback = hits.filter(h => h.original).sort((a, b) => b.original - a.original)
    const seen = new Set<string>(), options: typeof hits = []
    for (let i = 0; i < Math.max(primary.length, fallback.length); i++) {
      for (const entry of [primary[i], fallback[i]]) if (entry) {
        const key = identities.get(entry.c) ?? identity(entry.c)
        identities.set(entry.c, key)
        if (!seen.has(key)) { options.push(entry); seen.add(key) }
      }
    }
    return options
  }
}

function effects(nodes: StudioNode[]) {
  const kinds = [...new Set(nodes.map(n => n.kind).filter(k => isStudioSource(k) || k === 'image'))]
  return kinds.map(kind => {
    const group = nodes.filter(n => n.kind === kind)
    return studioLabels[kind] + ' × ' + group.length + ' · ' + group[0].task.slice(0, 48)
  })
}
function describe({ item, products }: Candidate, external: string[]): Choice {
  return { use: ref(item), name: item.plan.name,
    outputs: products.map(n => studioLabels[n.kind] + ' · ' + n.label + ' · ' + n.task.slice(0, 48)),
    effects: external }
}

/** Resolve only declared edges. An old revision must never become a same-named replacement. */
function upstream(items: WorkflowLibraryItem[], input: WorkflowLibraryInput) {
  const matches = items.flatMap(item => {
    const fixed = input.source
    if (fixed && (item.id !== fixed.id || item.revision !== fixed.revision)) return []
    const ports = item.plan.nodes.filter(n => n.kind === input.kind && item.outputs.includes(n.id))
    return ports.filter(n => fixed ? n.id === fixed.node
      : !formats.has(normalize(input.label)) && (n.label === input.label || ports.length === 1 && [item.plan.name, ...item.aliases].includes(input.label)))
      .map(node => ({ item, node }))
  })
  if (matches.length !== 1) throw new Error('请在工作流中明确上游「' + input.label + '」的可用版本')
  return matches[0]
}

function assemble(items: WorkflowLibraryItem[], shared: string | undefined) {
  const nodes: StudioNode[] = [], reused = new Map<string, Map<string, StudioNode>>()
  function add(item: WorkflowLibraryItem, goal: string, port?: StudioNode, path: string[] = []): StudioNode | undefined {
    if (path.includes(item.id)) throw new Error('工作流之间存在循环依赖')
    // One top-level result owns its dependencies. Crossing that boundary needs the
    // same explicit input as well as the same upstream definition and revision.
    if (!port && !shared) reused.clear()
    const reuse = !!port || goal === shared
    const prior = (reuse && reused.get(ref(item))) || new Map<string, StudioNode>()
    if (port && prior.has(port.id)) return prior.get(port.id)
    // A source port contributes its ancestors, never unrelated siblings or their publications.
    const slice = new Set<string>(), index = new Map(item.plan.nodes.map(n => [n.id, n]))
    const include = (id: string) => {
      if (slice.has(id) || prior.has(id)) return
      slice.add(id)
      index.get(id)?.needs.forEach(include)
    }
    if (port) include(port.id)
    const selected = item.plan.nodes.filter(n => port ? slice.has(n.id) : !prior.has(n.id))
    const bindings = new Map<string, StudioNode>()
    for (const input of item.inputs) if (selected.some(n => input.targets.includes(n.id))) {
      const source = upstream(items, input)
      bindings.set(input.id, add(source.item, shared || goal, source.node, [...path, item.id])!)
    }
    const context = join(item.replaceBrief ? undefined : item.plan.brief, goal === shared ? undefined : goal)
    const block = instantiate(item, bindings, context, selected, prior, goal, !!port)
    nodes.push(...block)
    if (nodes.length > 100) throw new Error('组合超出画布容量，请拆开运行')
    if (reuse) {
      for (const node of block) prior.set(node.origin.node, node)
      reused.set(ref(item), prior)
      if (port) return prior.get(port.id)
      // A published result can also serve a downstream goal, in either declaration order.
      for (const id of studioDeliveryIds(item.plan) ?? []) prior.get(id)!.deliver = true
    }
  }
  return { add, nodes }
}

/** Resolves a batch before executing any step. Choices expose only business differences. */
export function composeWorkflows(library: WorkflowLibraryItem[], input: WorkflowComposition, instruction: string): CompositionResult {
  const items = library.filter(i => i.enabled)
  const { goals, shared } = workflowCompositionSchema.parse(input)
  const search = discovery(items, instruction), parts = assemble(items, shared)
  const gaps: Gap[] = []
  const goalText = goals.map(g => g.goal).join('、')
  function take(c: Candidate, goal: string, explicit: boolean) {
    const start = parts.nodes.length
    try {
      parts.add(c.item, goal)
      const external = effects(parts.nodes.slice(start))
      if (!explicit && external.length) gaps.push({ goal, reason: '包含额外操作，请核对范围后选用。',
        choices: [describe(c, external)] })
    } catch (error) {
      gaps.push({ goal, reason: (error as Error).message })
    }
  }
  const uses = new Set(goals.flatMap(g => g.use ? [g.use] : []))
  const kinds = goals.map(g => g.kind).sort().join(',')
  const bundles = goals.length > 1 && goals.every(g => g.kind)
    ? (uses.size ? items.filter(i => uses.size === 1 && uses.has(ref(i))).map(candidate)
      : search({ goal: goalText }, goals.length).filter(h => h.rank).map(h => h.c))
      .filter(c => c.products.map(p => p.kind).sort().join(',') === kinds)
    : []
  // An overlapping label or extension is enough to suggest a choice, never to select a method.
  const named = (c: Candidate, g: Goal) => [...c.names, ...c.products.map(n => n.label)].some(name => namesMethod(g.goal, name))
  const whole = bundles.length === 1 && (uses.size || new Set(goals.flatMap(g => {
    const outputs = bundles[0].products.filter(n => n.kind === g.kind && namesMethod(g.goal, n.label))
    return outputs.length === 1 ? outputs : []
  })).size === goals.length)
  if (whole) take(bundles[0], goalText, !!uses.size)
  else for (const goal of goals) {
    if (goal.use) {
      const item = items.find(i => ref(i) === goal.use)
      const c = item && candidate(item)
      if (c && c.products.length === 1 && (!goal.kind || c.products[0].kind === goal.kind)) take(c, goal.goal, true)
      else gaps.push({ goal: goal.goal, reason: '指定的版本或成果范围不可用。' })
      continue
    }
    const hits = search(goal, 1).filter(h => !goal.kind || h.c.products[0].kind === goal.kind)
    const compatible = hits.filter(h => h.c.products[0].kind === goal.kind && (h.rank || h.exact))
    const exact = compatible.filter(h => h.exact)
    const options = exact.length ? exact : compatible.filter(h => named(h.c, goal))
    if (options.length === 1) take(options[0].c, goal.goal, false)
    else {
      const cards: Choice[] = []
      const candidates = new Set([...options.map(h => h.c), ...bundles, ...compatible.map(h => h.c), ...hits.map(h => h.c)])
      for (const c of candidates) {
        const preview = assemble(items, shared)
        try { preview.add(c.item, c.products.length > 1 ? goalText : goal.goal) }
        catch { continue } // A disabled or missing source cannot be selected to run.
        cards.push(describe(c, effects(preview.nodes)))
        if (cards.length === 3) break
      }
      gaps.push({ goal: goal.goal, reason: cards.length ? '请按实际成果选择 use 或改用通用能力。' : '没有合适的可复用流程。',
        ...(cards.length && { choices: cards }) })
    }
  }
  if (gaps.length) return { status: gaps.every(g => g.choices) ? 'choice' : 'unavailable', gaps }
  const plan = studioBoardPlanSchema.parse({ name: goalText.slice(0, 120), brief: shared ?? '', nodes: parts.nodes })
  studioLevels(plan.nodes)
  return { status: 'ready', plan: { ...plan, delivery: studioDeliverySelection(plan) } }
}
