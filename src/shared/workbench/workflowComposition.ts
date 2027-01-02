import { z } from 'zod'
import type { WorkflowLibraryDraft, WorkflowLibraryInput, WorkflowLibraryItem } from './workflowLibrary'
import { bindWorkflowMaterials, workflowDigest, type WorkflowMaterialInput, type WorkflowMaterialLookup } from './workflowDiscovery'
import { distinctStudioTargets, isStudioFile, isStudioSource, matchesStudioTarget, studioBoardPlanSchema, studioDeliveryIds, studioDeliverySelection,
  studioKinds, studioLabels, studioLevels, studioTargetFileSchema, studioTask, type StudioNode, type StudioPlan } from './studioPlan'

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
    if (node.inputNeeds?.includes(id)) (input.inputTargets ??= []).push(node.id)
    input.positions!.push(position)
    inputs.set(id, input)
  })
  const internal = new Set(nodes.flatMap(n => n.needs))
  const external = new Set(plan.nodes.filter(n => !chosen.has(n.id)).flatMap(n => n.needs))
  return {
    ...(!selected && plan.libraryRef?.id.startsWith('builtin:') && { forkedFrom: plan.libraryRef.id }),
    aliases: [], enabled: false, favorite: false, replaceBrief: true, inputs: [...inputs.values()],
    outputs: nodes.filter(n => external.has(n.id) || !internal.has(n.id)).map(n => n.id),
    plan: {
      name: nodes.length === 1 && nodes.length !== plan.nodes.length ? nodes[0].label : plan.name, brief: plan.brief,
      nodes: nodes.map(({ origin, ...n }) => ({ ...n, needs: n.needs.filter(id => chosen.has(id)),
        ...(n.inputNeeds && { inputNeeds: n.inputNeeds.filter(id => chosen.has(id)) }),
        ...(isStudioFile(n.kind) && { deliver: delivery.has(n.id) }) })),
    },
  }
}

function instantiate(item: WorkflowLibraryItem, bindings: Map<string, StudioNode>, brief: string,
  nodes = item.plan.nodes, prior?: Map<string, StudioNode>, replacement = brief, intermediate = false, standalone = false) {
  const ids = new Map(nodes.map(n => [n.id, standalone ? n.id : fresh()]))
  return nodes.map(node => {
    const mapped = (id: string) => ids.get(id) ?? prior!.get(id)!.id
    const needs = node.needs.map(mapped)
    const inputNeeds = node.inputNeeds?.map(mapped)
    const connections = item.inputs.flatMap(input => {
      const pos = input.targets.indexOf(node.id)
      if (pos < 0) return []
      const source = bindings.get(input.id)
      if (!source || source.kind !== input.kind) throw new Error('需要匹配的上游材料「' + input.label + '」')
      if (input.inputTargets?.includes(node.id)) inputNeeds?.push(source.id)
      return [{ id: source.id, at: input.positions?.[pos] ?? Infinity }]
    })
    for (const edge of connections.sort((a, b) => a.at - b.at)) needs.splice(edge.at, 0, edge.id)
    const context = join(brief, node.context)
    if (node.task.includes('{{需求}}') && !replacement.trim()) throw new Error('请先填写本次需求')
    return { ...node, id: ids.get(node.id)!, needs, ...(inputNeeds && { inputNeeds }), task: node.task.replaceAll('{{需求}}', () => replacement),
      ...(context && !isStudioSource(node.kind) && { context }),
      ...(intermediate && isStudioFile(node.kind) && { deliver: false }),
      origin: { id: item.id, revision: item.revision, node: node.id } }
  })
}

/** A named unfinished node belongs to the author even when it has no task yet. */
export function insertLibraryItem(plan: StudioPlan | null, item: WorkflowLibraryItem, bindings: Record<string, string>, brief?: string): StudioPlan {
  // Older empty canvases carried a single unnamed placeholder.
  if (plan && !plan.name && !plan.brief && plan.nodes.length === 1 &&
    !plan.nodes[0].label && !plan.nodes[0].task && !plan.nodes[0].context && !plan.nodes[0].needs.length) plan = null
  const source = new Map(plan?.nodes.map(n => [n.id, n]))
  const inputs = new Map(Object.entries(bindings).map(([id, sourceId]) => [id, source.get(sourceId)!]))
  const context = brief ?? (item.replaceBrief ? '' : item.plan.brief)
  const nodes = instantiate(item, inputs, plan ? context : '', item.plan.nodes, undefined, context, false, !plan)
  const merged = !plan ? { libraryRef: { id: item.id, revision: item.revision }, name: item.plan.name, brief: context, nodes }
    : { name: plan.name, brief: plan.brief, nodes: [...plan.nodes, ...nodes] }
  studioLevels(merged.nodes)
  return studioBoardPlanSchema.parse(merged)
}

export function libraryPlan(item: WorkflowLibraryItem, requirement: string): StudioPlan {
  const brief = join(item.replaceBrief ? '' : item.plan.brief, requirement)
  const plan = insertLibraryItem(null, item, {}, brief)
  return { ...plan, delivery: studioDeliverySelection(plan) }
}

const text = z.string().trim().min(1)
export const workflowCompositionSchema = z.object({
  goals: z.array(z.strictObject({ goal: text, kind: z.enum(studioKinds).optional(), use: text.optional(), recipe: text.optional(),
    targetFile: studioTargetFileSchema.optional() }).refine(matchesStudioTarget, '交付文件扩展名与目标类型不一致。')).min(1)
    .refine(goals => distinctStudioTargets(goals.map(g => g.targetFile)), '交付文件名重复，请为各件成果指定不同的文件名。'),
  shared: text.optional().describe('仅描述共用要求或来源，不用于绑定字段或授权。'),
}).strict()
export type WorkflowComposition = z.infer<typeof workflowCompositionSchema>
type Goal = WorkflowComposition['goals'][number]
type Selection = { index: number; use: string; sources?: string[]; sourceDigest?: string }
export type WorkflowRecheck = { automatic: ReadonlySet<number>; pins: ReadonlyMap<number, Selection>; handoff: readonly number[] }
type Choice = { use: string; name: string; outputs: string[]; effects: string[] }
type GoalGap = { index: number; goal: string; reason: string; choices?: Choice[] }
type Gap = GoalGap & { also?: GoalGap[] }
type Decision = {
  matched: (Selection & { goal: string; capabilities: StudioNode['kind'][]; reason: string })[]
  gaps: Gap[]
  candidates: (Selection & Choice)[]
  extraEffects: string[]
}
export type CompositionResult = Decision & (
  | { status: 'ready'; plan: StudioPlan; bindings?: ReadonlyMap<string, WorkflowMaterialInput[]> }
  | { status: 'choice' | 'unavailable' }
)

// Matching and binding use labels. Task text is never sent to the chooser.
const normalize = (s: string) => s.normalize('NFKC').trim().toLowerCase()
// A Studio default describes a format, not the user's choice of a particular recipe.
const formats = new Set([...studioKinds, ...Object.values(studioLabels)].map(normalize))
const namesMethod = (goal: string, label: string) => {
  const name = normalize(label)
  return !!name && !formats.has(name) && normalize(goal).includes(name)
}
function terms(value: string, includeCharacters = false) {
  return new Set(normalize(value).match(/[a-z0-9]+|[\p{Script=Han}]+/gu)?.flatMap(word =>
    /^[a-z0-9]/.test(word) ? [word] : [
      ...Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)),
      ...(includeCharacters ? [...word] : []),
    ]))
}

function candidate(item: WorkflowLibraryItem, suggest = false) {
  const files = new Set(studioDeliveryIds(item.plan))
  // A cut edge exposes a port, not necessarily a product. Keep the original
  // publication / non-file priority and use candidate HTML only as a fallback.
  const outputs = item.plan.nodes.filter(n => item.outputs.includes(n.id))
  const primary = files.size ? item.plan.nodes.filter(n => files.has(n.id)) : outputs.filter(n => !isStudioFile(n.kind))
  const products = primary.length ? primary : outputs.filter(n => n.kind === 'html' && n.deliver === false)
  const names = [item.plan.name, ...item.aliases].map(normalize).filter(Boolean)
  const keys = terms([...names, ...products.map(n => n.label)].join(' '), suggest)
  return { item, products, keys, names }
}
type Candidate = ReturnType<typeof candidate>

/** A format can disambiguate unlike outputs. Repeated formats need a
 * distinct label match for every goal, even when a version was specified. */
function bundleCoverage(c: Candidate, goals: Goal[]) {
  const assigned = new Set<StudioNode>()
  let named = true
  for (const goal of goals) {
    const sameKind = c.products.filter(n => n.kind === goal.kind)
    const matches = sameKind.filter(n => namesMethod(goal.goal, n.label))
    const exact = matches.filter(n => normalize(n.label) === normalize(goal.goal))
    const direct = exact.length ? exact : matches
    if (direct.length !== 1) named = false
    const options = direct.length ? direct : sameKind.length === 1 ? sameKind
      : sameKind.filter(n => namesMethod(n.label, goal.goal))
    if (options.length !== 1 || assigned.has(options[0])) return
    assigned.add(options[0])
  }
  // Keep the mapping even when the library's declaration order differs from the goals.
  return { c: { ...c, products: [...assigned] }, named }
}

/** Collapse copies only when content and wiring agree, including the order of reference images. */
function identity({ item }: Candidate) {
  // Equal recipes can resolve to different authorizations for each origin.
  if (item.plan.nodes.some(n => n.materials)) return ref(item)
  const ids = new Map(item.plan.nodes.map((node, i) => [node.id, i]))
  const indices = (list: string[]) => list.map(id => ids.get(id))
  return JSON.stringify([item.replaceBrief ? null : item.plan.brief, indices(item.outputs),
    item.inputs.map(({ id, targets, ...rest }) => [rest, indices(targets)]),
    item.plan.nodes.map(({ id, needs, origin, ...node }) => [node, indices(needs)])])
}

function discovery(items: WorkflowLibraryItem[], instruction: string, suggest = false) {
  const catalog = items.map(item => candidate(item, suggest)).filter(c => c.products.length)
  // Users often describe an operation rather than name a product. For local
  // suggestions only, also match words in the recipe, never attached sources.
  if (suggest) for (const { item, keys } of catalog) {
    for (const node of item.plan.nodes) if (!isStudioSource(node.kind))
      for (const key of terms(node.task, true)) keys.add(key)
  }
  const frequency = new Map<string, number>()
  for (const c of catalog) for (const key of c.keys) frequency.set(key, (frequency.get(key) ?? 0) + 1)
  const original = terms(instruction, suggest)
  // Distinct-term BM25. Search each goal independently and interleave original wording.
  const average = catalog.reduce((total, c) => total + c.keys.size, 0) / catalog.length || 1
  const score = (row: Candidate, query: Set<string>) => {
    let sum = 0
    for (const key of query) if (row.keys.has(key) && !(suggest && catalog.length > 1 && frequency.get(key)! > catalog.length / 2))
      sum += Math.log((catalog.length + 1) / (frequency.get(key)! + 0.5)) * (suggest && key.length === 1 ? 0.4 : 1)
    return sum / (1.3 + 0.9 * row.keys.size / average)
  }
  const raw = new Map(catalog.map(row => [row, score(row, original)]))
  const identities = new Map<Candidate, string>()
  return (goal: Goal, count?: number) => {
    const wanted = normalize(goal.goal), words = terms(wanted, suggest)
    const hits = catalog.filter(c => count === undefined || c.products.length === count).map(c => ({
      c, exact: !formats.has(wanted) && c.names.includes(wanted), rank: score(c, words), original: raw.get(c)!,
    })).filter(h => h.exact || h.rank || h.original || suggest && h.c.names.some(name => namesMethod(instruction, name)))
    const primary = hits.filter(h => suggest || h.exact || h.rank).sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank)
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

/** Orient the first decision with labels only. Resolving a method still requires
 * the ordinary version, input, side-effect and coverage checks at invocation. */
export function workflowHints(items: WorkflowLibraryItem[], instruction: string) {
  const hits = discovery(items.filter(i => i.enabled), instruction, true)({ goal: instruction })
    .filter(({ c }) => c.products.every(p => isStudioFile(p.kind) && p.deliver !== false))
  const named = hits.filter(({ c }) => c.names.some(name => namesMethod(instruction, name)))
  const options = named.length ? named : hits
  const hints: { name: string; kinds: StudioNode['kind'][]; labels?: string[] }[] = []
  let size = 0
  for (const { c } of options) {
    const hint = { name: c.item.plan.name, kinds: c.products.map(p => p.kind),
      ...(c.products.length > 1 && { labels: c.products.map(p => p.label) }) }
    const length = JSON.stringify(hint).length
    if (size + length > 600) continue
    hints.push(hint)
    size += length
    if (hints.length === 10) break
  }
  return hints
}

const requiresSelection = (node: StudioNode) => node.kind === 'image' || !!node.author && node.author.observation !== 'none'
const isExternal = (node: StudioNode) => isStudioSource(node.kind) || requiresSelection(node)
function effects(nodes: StudioNode[]) {
  const groups = new Map<string, { node: StudioNode; count: number }>()
  for (const node of nodes) {
    const key = node.kind + ':' + node.author?.observation + ':' + node.task
    const group = groups.get(key)
    if (group) group.count++
    else groups.set(key, { node, count: 1 })
  }
  return [...groups.values()].map(({ node, count }) => studioLabels[node.kind]
    + (node.author && node.author.observation !== 'none' ? node.author.observation === 'single' ? '（观察一次）' : '（多轮观察）' : '') + ' × ' + count + ' · ' + node.task.slice(0, 48))
}

function summarizeEffects(gaps: GoalGap[], nodes: StudioNode[], operations: Map<string, StudioNode>) {
  if (!gaps.length) return effects(nodes.filter(isExternal))
  if (!gaps.some(g => (g.choices?.length ?? 0) > 1)) return effects([...operations.values()])
  // Alternatives cannot run together. Scope each estimate to its option;
  // a bundle shares a single card across all the goals it would cover.
  const estimates = new Map<Choice, string[]>()
  for (const gap of gaps) for (const card of gap.choices ?? []) {
    const scope = card.outputs.length > 1 ? '整包' : gap.goal
    estimates.set(card, card.effects.map(effect => scope + '（' + card.use + '）· ' + effect))
  }
  return [...effects(nodes.filter(isExternal)), ...[...estimates.values()].flat()]
}
function describe({ item, products }: Candidate, external: string[]): Choice {
  return { use: ref(item), name: item.plan.name,
    outputs: products.map(n => studioLabels[n.kind] + ' · ' + n.label + ' · ' +
      (n.task.length <= 48 ? n.task : n.task.slice(0, 16) + '…')),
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
  if (matches.length !== 1) {
    if (input.source && items.some(i => i.id === input.source!.id && i.revision !== input.source!.revision))
      throw new Error('上游「' + input.label + '」版本冲突。')
    throw new Error('请在工作流中明确上游「' + input.label + '」的可用版本和授权。')
  }
  return matches[0]
}

type Parts = {
  nodes: StudioNode[]
  plan: StudioPlan
  reused: Map<string, Map<string, StudioNode>>
  ports: Map<string, string>
  materials: Map<string, NonNullable<ReturnType<WorkflowMaterialLookup>>>
  contents: Map<string, string>
  bindings: Map<string, WorkflowMaterialInput[]>
  pins: Map<string, string[]>
}

/** Fork per method, including promotions of an intermediate to a delivery.
 * An unresolved second input must leave no trace of the first input. */
function assemble(items: WorkflowLibraryItem[], header: Pick<StudioPlan, 'name' | 'brief'>, lookup: WorkflowMaterialLookup | undefined,
  base: Parts | undefined, method: WorkflowLibraryItem, target: string, targetFiles: Map<string, string | undefined>) {
  const shared = header.brief
  const nodes = base?.nodes.slice() ?? []
  const reused = new Map(shared ? base?.reused : undefined)
  const ports = new Map(shared ? base?.ports : undefined)
  const materials = new Map(shared ? base?.materials : undefined)
  const contents = new Map(base?.contents)
  const bindings = new Map(base?.bindings), pins = new Map(base?.pins)
  const roots: StudioNode[] = []
  function add(item: WorkflowLibraryItem, goal: string, port?: StudioNode, path: string[] = []): StudioNode | undefined {
    if (path.includes(item.id)) throw new Error('工作流之间存在循环依赖')
    // One top-level result owns its dependencies. Crossing that boundary needs the
    // same explicit input as well as the same upstream definition and revision.
    const reuse = !!port || goal === shared
    const prior = new Map(reuse ? reused.get(ref(item)) : undefined)
    if (port && prior.has(port.id)) return prior.get(port.id)
    // A second named delivery needs its own worker even if its brief is identical.
    if (!port) for (const [id, targetFile] of targetFiles) {
      const published = prior.get(id)
      if (published?.deliver && (targetFile || published.targetFile)) prior.delete(id)
    }
    // A source port contributes its ancestors, never unrelated siblings or their publications.
    const slice = new Set<string>(), index = new Map(item.plan.nodes.map(n => [n.id, n]))
    const include = (id: string) => {
      if (slice.has(id) || prior.has(id)) return
      slice.add(id)
      index.get(id)?.needs.forEach(include)
    }
    if (port) include(port.id)
    const selected = item.plan.nodes.filter(n => port ? slice.has(n.id) : !prior.has(n.id))
    const inputs = new Map<string, StudioNode>()
    for (const input of item.inputs) if (selected.some(n => input.targets.includes(n.id))) {
      const source = upstream(items, input)
      const slot = normalize(input.label), pin = ref(source.item) + '/' + source.node.id
      if (shared && ports.has(slot) && ports.get(slot) !== pin)
        throw new Error('共享来源「' + input.label + '」的素材、版本或授权不一致。')
      ports.set(slot, pin)
      inputs.set(input.id, add(source.item, shared || goal, source.node, [...path, item.id])!)
    }
    const context = join(item.replaceBrief ? undefined : item.plan.brief, goal === shared ? undefined : goal)
    const block = instantiate(item, inputs, context, selected, prior, goal, !!port)
    for (const node of block) if (node.materials) {
      const refs: string[] = []
      bindings.set(node.id, bindWorkflowMaterials(node, lookup, materials, contents, refs))
      pins.set(node.id, refs)
    }
    nodes.push(...block)
    if (nodes.length > 100) throw new Error('组合超出画布容量，请拆开运行')
    if (reuse) {
      for (const node of block) prior.set(node.origin.node, node)
      reused.set(ref(item), prior)
      if (port) return prior.get(port.id)
    }
    // Promote a reused upstream only when the method publishes it. A filename
    // alone never promotes a candidate, nor mutates another preview's nodes.
    const publications = new Set(studioDeliveryIds(item.plan))
    for (const node of reuse ? item.plan.nodes.map(n => prior.get(n.id)!) : block) {
      const id = node.origin!.node, targetFile = targetFiles.get(id)
      const promote = reuse && publications.has(id) && !node.deliver
      if (promote || targetFile) {
        const output = { ...node, ...(promote && { deliver: true }), ...(targetFile && { targetFile }) }
        nodes[nodes.indexOf(node)] = output
        if (reuse) prior.set(id, output)
        roots.push(output)
      } else {
        roots.push(node)
      }
    }
  }
  add(method, target)
  // Substitution and context joining can exceed the limits of a valid library draft.
  const checked = studioBoardPlanSchema.safeParse({ ...header, nodes })
  if (!checked.success) {
    const issue = checked.error.issues[0]
    const reason = issue.code === 'too_big' ? '超过上限 ' + issue.maximum : issue.message
    throw new Error(ref(method) + ' 展开后，' + issue.path.join('.') + ' ' + reason + '。')
  }
  // Walk the actual closure, including ancestors reused from earlier goals.
  const index = new Map(nodes.map(n => [n.id, n])), closure = new Set(roots)
  const references = new Set<string>()
  for (const node of closure) {
    const origin = node.origin!
    if (origin.id !== method.id) references.add(origin.id + '@' + origin.revision + '/' + origin.node)
    for (const pin of pins.get(node.id) ?? []) references.add(pin)
    for (const id of node.needs) closure.add(index.get(id)!)
  }
  // The inventory is useful for display but cannot distinguish swapped ports.
  // Pin actual inputs in consumer order, using library origins, never fresh IDs.
  const inputs = [...closure].filter(n => n.needs.length || n.materials || isExternal(n))
    .map(n => [n.origin, n.needs.map(id => index.get(id)!.origin), n.materials, pins.get(n.id),
      isExternal(n) ? [n.kind, n.task, n.context, n.author?.observation] : null])
  const sources = [...references].sort()
  const sourceDigest = inputs.length ? workflowDigest(inputs) : undefined
  studioLevels(nodes)
  // Reuse relies on node identity. Only hand the parsed copy to the caller.
  const parts = { nodes, plan: checked.data, reused, ports, materials, contents, bindings, pins }
  const added = nodes.slice(base?.nodes.length ?? 0)
  added.forEach(studioTask)
  // A confirmed shared read can serve other consumers. Each consumer of a
  // generated image still needs to accept that operation, even when reused.
  const operations = [...closure].filter(n => requiresSelection(n) || isStudioSource(n.kind) && added.includes(n))
  const read = operations.length === 1 && isStudioSource(operations[0].kind) ? operations[0].origin : undefined
  const sharedRead = shared && read && read.id !== method.id ? JSON.stringify(read) : undefined
  return { parts, sources, sourceDigest, sharedRead, operations, capabilities: [...new Set([...closure].map(n => n.kind))],
    usesMaterials: [...closure].some(n => n.materials) }
}

/** A plain call starts a fresh discovery. Only resolveLibraryWorkflow can turn
 * a previous receipt and index/use choices into an out-of-band recheck. */
export function composeWorkflows(library: WorkflowLibraryItem[], input: WorkflowComposition, instruction: string,
  lookup?: WorkflowMaterialLookup, recheck?: WorkflowRecheck, allowPartial = false): CompositionResult {
  if (input.goals.some(g => 'sources' in g || 'sourceDigest' in g))
    return { status: 'unavailable', matched: [], candidates: [], extraEffects: [],
      gaps: input.goals.map(({ goal }, index) => ({ index, goal, reason: '来源由宿主复核，请重新发现工作流。' })) }
  const items = library.filter(i => i.enabled)
  const { goals, shared } = workflowCompositionSchema.parse(input)
  const search = discovery(items, instruction)
  let parts: Parts | undefined
  const decision: Decision = { matched: [], gaps: [], candidates: [], extraEffects: [] }
  const { matched, gaps, candidates, extraEffects } = decision
  const goalText = goals.map(g => g.goal).join('、')
  const header = { name: goalText.slice(0, 120), brief: shared ?? '' }
  const pending = new Map<number, ReturnType<typeof search>>()
  // Skipping a choice hands that goal to the caller. A newly added library
  // method must never capture it while the selected methods are rechecked.
  const handoff = new Set(recheck?.handoff)
  const operations = new Map<string, StudioNode>()
  function preview(c: Candidate, index: number, base = parts) {
    const bundle = c.products.length > 1
    const targetFiles = new Map(c.products.map((node, i) => [node.id, goals[bundle ? i : index].targetFile]))
    const { sources, sourceDigest, sharedRead, operations, capabilities, usesMaterials, parts: next } = assemble(items, header, lookup,
      bundle ? undefined : base, c.item, bundle ? goalText : goals[index].goal, targetFiles)
    for (const i of bundle ? goals.keys() : [index]) {
      const pinned = recheck?.pins.get(i)
      if (!pinned) continue
      if (pinned.use !== ref(c.item)) throw new Error('指定的方法版本不一致。')
      const expected = pinned.sources ?? []
      if (expected.length !== sources.length || sources.some((pin, i) => expected[i] !== pin))
        throw new Error('来源版本或内容冲突，或授权已改变，请重新选择。')
      if (pinned.sourceDigest !== sourceDigest)
        throw new Error('来源输入顺序或额外操作冲突，请重新选择。')
    }
    const selection = { index, use: ref(c.item), ...(sources.length && { sources }), ...(sourceDigest && { sourceDigest }) }
    const writes = c.products.filter(n => isStudioFile(n.kind)).map(n =>
      n.deliver === false ? '仅生成候选，待主创决定' : '保存独立文件 · ' + studioLabels[n.kind])
    const hints = [...new Set([...writes, ...(usesMaterials ? ['使用当前授权素材'] : [])])]
    const main = c.products[0]
    const extra = operations.some(n => requiresSelection(n) || bundle || goals[index].kind !== main.kind
      || n.origin!.id !== c.item.id || n.origin!.node !== main.id)
    return { next, selection, capabilities, operations, sharedRead, hints, extra, card: describe(c, effects(operations)) }
  }
  function recordEffects(option: ReturnType<typeof preview>) {
    for (const node of option.operations) {
      const origin = node.origin!
      // Separate previews allocate fresh IDs even for the same shared port.
      const reused = shared && option.next.reused.get(origin.id + '@' + origin.revision)?.get(origin.node) === node
      operations.set(reused ? JSON.stringify(origin) : node.id, node)
    }
    extraEffects.push(...option.hints)
  }
  function offer(option: ReturnType<typeof preview>, index = option.selection.index) {
    candidates.push({ ...option.selection, index, ...option.card, effects: [...option.card.effects, ...option.hints] })
    recordEffects(option)
    return option.card
  }
  const deferred = new Map<number, Candidate>()
  const readPrompts = new Map<string, Gap>()
  function canDefer(index: number) {
    return goals.some((g, i) => i > index && (g.goal === shared || g.use && !recheck?.automatic.has(i)))
  }
  function recordMatches(option: ReturnType<typeof preview>, targets: number[], explicit: boolean) {
    recordEffects(option)
    for (const i of targets) matched.push({
      ...option.selection, index: i, goal: goals[i].goal, capabilities: option.capabilities,
      reason: explicit ? '主创选用' : '名称与类型匹配',
    })
  }
  function take(c: Candidate, index: number, prepared?: ReturnType<typeof preview>) {
    const targets = c.products.length > 1 ? [...goals.keys()] : [index]
    try {
      const option = prepared ?? preview(c, index)
      const explicit = targets.every(i => !!goals[i].use && !recheck?.automatic.has(i))
      if (!explicit && option.extra) {
        // A later explicit choice or a requested shared source can satisfy
        // this dependency. A preview must never reserve its slot.
        if (!deferred.has(index) && canDefer(index)) {
          deferred.set(index, c)
          return
        }
        // Display a single prompt for a common upstream read. Its consumers
        // remain separate unresolved goals, each with its own candidate pins.
        const read = targets.length === 1 && option.sharedRead
        for (const i of targets) {
          const gap = { index: i, goal: goals[i].goal, reason: '包含额外操作，请核对范围后选用。',
            choices: [offer(option, i)] }
          const prompt = read && readPrompts.get(read)
          if (prompt) (prompt.also ??= []).push(gap)
          else {
            gaps.push(gap)
            if (read) readPrompts.set(read, gap)
          }
        }
        return
      }
      parts = option.next
      recordMatches(option, targets, explicit)
    } catch (error) {
      for (const i of targets) gaps.push({ index: i, goal: goals[i].goal, reason: (error as Error).message })
    }
  }
  const specified = goals.some(g => g.use)
  // Use the model's selected label for matching only. Keep the actual brief
  // unchanged, and never turn a suggestion into an explicit version grant.
  const selection = goals.map(g => g.recipe ? { ...g, goal: g.recipe } : g)
  const kinds = goals.map(g => g.kind).sort().join(',')
  const possible = !handoff.size && goals.length > 1 && goals.every(g => g.kind)
    ? (specified ? items.filter(i => goals.every(g => g.use === ref(i))).map(item => candidate(item))
      : search({ goal: selection.map(g => g.goal).join('、') }, goals.length).filter(h => h.rank).map(h => h.c))
      .filter(c => c.products.map(p => p.kind).sort().join(',') === kinds)
      .map(c => bundleCoverage(c, selection))
    : []
  const bundles = possible.filter(b => b !== undefined)
  let bundleFailure: string | undefined
  const feasibleBundles = specified ? [] : bundles.flatMap(({ c, named }) => {
    try { return [{ c, named, option: preview(c, 0) }] }
    catch (error) {
      bundleFailure ??= (error as Error).message
      return []
    }
  })
  // An overlapping label or extension is enough to suggest a choice, never to select a method.
  const named = (c: Candidate, g: Goal) => [...c.names, ...c.products.map(n => n.label)].some(name => namesMethod(g.goal, name))
  function singleMethods(goal: Goal) {
    const hits = search(goal, 1).filter(h => !goal.kind || h.c.products[0].kind === goal.kind)
    const compatible = hits.filter(h => h.c.products[0].kind === goal.kind && (h.rank || h.exact))
    const exact = compatible.filter(h => h.exact)
    const options = exact.length ? exact : compatible.filter(h => named(h.c, goal))
    return { automatic: options.length === 1 ? options[0].c : undefined,
      ranked: [...new Set([...options, ...compatible, ...hits])] }
  }
  // A partial match would pin its goal against every competing kit. Preview
  // the singles together before committing any match or recording its effects.
  function takeCompleteSingles(methods: (Candidate | undefined)[]) {
    if (!methods.every(c => c !== undefined)) return false
    const staged: ReturnType<typeof preview>[] = []
    const deferred: number[] = []
    let current = parts
    const stage = (index: number) => {
      const option = preview(methods[index], index, current)
      if (option.extra) return false
      staged[index] = option
      current = option.next
      return true
    }
    try {
      for (const index of methods.keys()) {
        if (stage(index)) continue
        if (!canDefer(index)) return false
        deferred.push(index)
      }
      if (!deferred.every(stage)) return false
    } catch {
      // An incompatible combination need not rule out its individual methods.
      return false
    }
    // The final plan follows dependency order, but matches follow the requested goal order.
    parts = current
    staged.forEach((option, i) => recordMatches(option, [i], false))
    return true
  }
  const whole = feasibleBundles.length === 1 && feasibleBundles[0].named ? feasibleBundles[0] : undefined
  if (specified && bundles.length === 1) take(bundles[0].c, 0)
  else if (whole) take(whole.c, 0, whole.option)
  else if (!specified && feasibleBundles.length > 0) {
    const singles = selection.map(singleMethods)
    if (!takeCompleteSingles(singles.map(s => s.automatic))) {
      singles.forEach(({ ranked }, i) => pending.set(i, ranked))
    }
  } else for (const [index, goal] of goals.entries()) {
    if (handoff.has(index)) {
      gaps.push({ index, goal: goal.goal, reason: '由主创继续。' })
      continue
    }
    if (goal.use) {
      const item = items.find(i => ref(i) === goal.use)
      const c = item && candidate(item)
      if (c && c.products.length === 1 && (!goal.kind || c.products[0].kind === goal.kind)) take(c, index)
      else gaps.push({ index, goal: goal.goal, reason: item ? '指定的成果范围不可用。'
        : items.some(i => goal.use!.startsWith(i.id + '@')) ? '指定方法版本冲突，请重新选择。' : '指定方法已停用或不存在。' })
      continue
    }
    const { automatic, ranked } = singleMethods(selection[index])
    if (automatic) take(automatic, index)
    else pending.set(index, ranked)
  }
  for (const [index, c] of deferred) take(c, index)
  for (const index of pending.keys()) gaps.push({ index, goal: goals[index].goal, reason: '没有合适的可复用流程。' })
  const targets = gaps.flatMap(g => [g, ...(g.also ?? [])])
  // A bundle must fit on every open target. Reserve its slots before filling single-method lists.
  const limit = 3
  if (!whole && !parts && !specified) {
    for (const { option } of feasibleBundles) {
      if (targets.some(g => g.choices?.length === limit)) break
      for (const gap of targets) {
        gap.reason = '请选择单件方法，或选用覆盖全部目标的整包。'
        gap.choices ??= []
        gap.choices.push(offer(option, gap.index))
      }
    }
  }
  // Check suggestions against all the selected methods, even those listed later.
  for (const gap of targets) {
    const { index } = gap
    const hits = pending.get(index)
    if (!hits) continue
    const cards = gap.choices ?? []
    let failure: string | undefined
    const relevant = hits.filter(h => h.rank || h.exact || !matched.some(m => m.use === ref(h.c.item)))
    for (const { c } of relevant) {
      if (cards.length === limit) break
      try { cards.push(offer(preview(c, index))) }
      catch (error) { failure ??= (error as Error).message }
    }
    if (gap.choices) continue
    const clarify = !parts && possible.length > bundles.length && !cards.length && !failure && !bundleFailure
    if (cards.length || clarify) gap.choices = cards
    if (cards.length) gap.reason = '请按实际成果选择 use 或改用通用能力。'
    else if (clarify) gap.reason = '整包中的同类成果无法逐一对应，请明确各项目标。'
    else if (failure) gap.reason = failure
    else if (allowPartial && !recheck && !bundleFailure) handoff.add(index)
  }
  if (bundleFailure) {
    for (const gap of targets) gap.reason = gap.choices?.length ? join(gap.reason, bundleFailure) : bundleFailure
  }
  decision.extraEffects = [...summarizeEffects(targets, parts?.nodes ?? [], operations), ...new Set(extraEffects)]
  matched.sort((a, b) => a.index - b.index)
  gaps.sort((a, b) => a.index - b.index)
  // A graph can start with independent matches only. Ambiguous candidates,
  // failed pins and extra operations still require the usual discovery turn.
  if (!parts || gaps.some(gap => !allowPartial || !handoff.has(gap.index)))
    return { status: gaps.every(g => g.choices) ? 'choice' : 'unavailable', ...decision }
  const { plan } = parts
  const name = gaps.length ? matched.map(m => m.goal).join('、').slice(0, 120) : plan.name
  return { status: 'ready', ...decision, plan: { ...plan, name, delivery: studioDeliverySelection(plan) },
    ...(parts.bindings.size && { bindings: parts.bindings }) }
}
