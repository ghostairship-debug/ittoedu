import { describe, expect, it } from 'vitest'
import { compileWorkflowPlan, plannedWorkflowProduct, validateWorkflowProduct, workflowProductSchema, workflowTaskIdentity, workflowTextProduct } from '../../src/core/tools/WorkflowIntent'
import { resolveWorkflowDefinition, workflowTool, workflowAdvancedInputSchema } from '../../src/core/tools/WorkflowTools'
import { createWorkflow, exitWorkflow, reviseWorkflow, validateWorkflowDefinition, validateWorkflowState, resolveWorkflowInput } from '../../src/main/workbench/execution/workflowGraph'
import { settleWorkflowTool } from '../../src/main/workbench/execution/workflowExecution'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { ordinaryTools } from '../../src/core/tools/ordinaryTools'
import { executeViewCheck, viewCheckInputSchema } from '../../src/core/tools/ViewActionTools'

describe('intent compilation using the existing workflow graph', () => {
  const plan = { name: '业务报告', shared: '保留负数和最新版本', materials: ['orders.csv', 'stock.csv'], tasks: [
    { name: '收入', task: '按SKU汇总净收入', output: { path: 'reports/revenue.json', requiredKeys: ['rows', 'total'] } },
    { name: '库存', task: '计算可用库存', output: { path: 'stock.json' } },
    { name: '解释', task: '解释两个结果的关系', after: ['收入', '库存'], materials: [] },
  ] }
  it('supplies identities, sources, expected files, original artifact selection and delivery without model protocol', () => {
    const compiled = compileWorkflowPlan(plan)
    expect(validateWorkflowDefinition(compiled)).toEqual(compiled)
    const income = compiled.nodes.find(node => node.id === workflowTaskIdentity('收入'))!
    expect(income).toMatchObject({ kind: 'worker', label: '收入', product: { file: 'reports/revenue.json', format: 'json', requiredKeys: ['rows', 'total'] },
      delegation: { delivery: 'files', outputs: ['reports/revenue.json'], sources: ['orders.csv', 'stock.csv'] } })
    const save = compiled.nodes.find(node => node.id === income.id + ':save')!
    expect(save).toMatchObject({ kind: 'tool', needs: [income.id], call: { name: 'file.save',
      input: { source: { $artifact: { node: income.id, name: 'reports/revenue.json' } }, destination: 'reports/revenue.json' } } })
    if (save.kind !== 'tool' || income.kind !== 'worker') throw new Error('缺少成果交付')
    expect(plannedWorkflowProduct(compiled, save)).toEqual(income.product)
    const legacy = { ...save, call: { ...save.call, name: 'artifact.save' } }
    expect(plannedWorkflowProduct(compiled, legacy)).toEqual(income.product)
    expect(plannedWorkflowProduct(compiled, { ...save, call: { name: 'file.save', input: { target: 'unrelated' } } })).toBeUndefined()
    const explain = compiled.nodes.find(node => node.id === workflowTaskIdentity('解释'))!
    expect(explain).toMatchObject({ delegation: { delivery: 'text', sources: [] } })
    expect(explain.needs).toContain(income.id)
    expect(explain.needs).toContain(income.id + ':save')
    expect(JSON.stringify(compiled)).not.toContain('job.wait')
    expect(resolveWorkflowDefinition({ action: 'start', plan })).toEqual(compiled)
  })
  it('keeps identity independent of task order and title length without duplicating parent history', () => {
    const old = compileWorkflowPlan(plan), reordered = compileWorkflowPlan({ ...plan, tasks: [...plan.tasks].reverse() })
    expect(reordered.nodes.map(node => node.id).sort()).toEqual(old.nodes.map(node => node.id).sort())
    expect(workflowTaskIdentity('页面标题'.repeat(500)).length).toBeLessThan(100)
    expect(plan.tasks[0].task).toBe('按SKU汇总净收入')
  })
  const slideAuthor = { name: '呈现稿', task: '分幕讲述海底生态', materials: ['采访记录.md'] }
  const script = '稿件/呈现稿.md'
  const slides = { project: 'document-1', firstPage: 'index.html' }
  const reader = { name: '核对讲义', task: '根据已装配的作品核对讲义', after: [slideAuthor.name] }
  it('creates named GLX files with the same file.write contract for programs and slides', () => {
    const graph = compileWorkflowPlan({ tasks: [
      { name: '互动', task: '制作互动', output: { path: 'index.html', program: { create: '互动.glx', save: true } } },
      { ...slideAuthor, output: { path: script, slides: { create: '成品/海底.glx', save: true } } },
    ] })
    const program = workflowTaskIdentity('互动'), deck = workflowTaskIdentity(slideAuthor.name)
    const created = graph.nodes.filter(node => node.kind === 'tool' && node.call.name === 'file.write')
    expect(created).toMatchObject([
      { id: program + ':create-program', needs: [program], call: { input: {
        mode: 'create', kind: 'glx-v2', destination: '互动.glx', manuscript: { from: { $artifact: { node: program, name: 'index.html' } } } } } },
      { id: deck + ':create-slides', needs: [deck + ':save'], call: { input: {
        mode: 'create', kind: 'glx-v2', destination: '成品/海底.glx', manuscript: { pagesFrom: { $artifact: { node: deck, name: script } } } } } },
    ])
    expect(graph.nodes.some(node => node.kind === 'tool' && node.call.name === 'file.create')).toBe(false)
  })
  it('seals the author reply and adopts the published manuscript before saving and checking its GLX', () => {
    const check = { name: 'file.read', input: { source: 'project', project: slides.project, section: 'deck' } }
    const compiled = resolveWorkflowDefinition({ action: 'start', plan: { tasks: [
      { ...slideAuthor, output: { path: script, slides: { ...slides, assetBase: '照片', save: true } }, check }, reader,
    ] } })!
    const id = workflowTaskIdentity(slideAuthor.name)
    const [author, publish, adopt, save, inspect, review] = validateWorkflowDefinition(compiled).nodes
    expect(author).toMatchObject({ id, kind: 'worker', product: { file: script, format: 'text' },
      delegation: { delivery: 'text', sources: slideAuthor.materials } })
    if (author?.kind !== 'worker' || adopt?.kind !== 'tool') throw new Error('Expected slide author and adoption tool')
    expect(author.task).toContain(slideAuthor.task)
    expect(author.task).toMatch(/html/i)
    expect(author.task).toContain('data-jump="start"')
    expect(author.task).toContain('data-jump="page-2"')
    expect(publish).toMatchObject({ id: id + ':save', needs: [id], call: { name: 'file.save',
      input: { source: { $artifact: { node: id, name: script } }, destination: script } } })
    expect(adopt).toMatchObject({ id: id + ':slides', needs: [publish!.id], call: { name: 'project.edit',
      input: { ...slides, assetBase: '照片', pagesFrom: { $artifact: { node: id, name: script } } } } })
    expect(save).toMatchObject({ id: id + ':save-slides', needs: [adopt.id], call: { name: 'file.save', input: { target: slides.project } } })
    expect(inspect).toMatchObject({ id: id + ':check', needs: [save!.id], call: check })
    const dependencies = [id, inspect!.id]
    expect(review!.needs).toEqual(dependencies)
    const revised = resolveWorkflowDefinition({ action: 'revise', revision: 1, reason: '复核交付', plan: { tasks: [reader] } }, compiled)!
    expect(revised.nodes[0]!.needs).toEqual(dependencies)

    for (const applied of [true, false]) {
      const state = createWorkflow(compiled)
      state.nodes[id]!.status = state.nodes[publish!.id]!.status = 'succeeded'
      const application = state.nodes[adopt.id]!
      application.status = 'running'
      settleWorkflowTool(application, { origin: 'host', callId: 'adopt', providerCallId: 'adopt', requestId: 'workflow:1',
        call: adopt.call, state: 'returned', result: applied ? { kind: 'read', data: {
          operationId: 'adopt', status: 'applied', pageCount: 2, beforeRevision: 0, revision: 1, overlaps: [], outOfBounds: [] } }
          : { kind: 'error', code: 'workflow-source-invalid', message: '部分画面缺少内容' } }, 1)
      expect(application.status).toBe(applied ? 'succeeded' : 'failed')
      expect(save!.needs!.every(key => state.nodes[key]!.status === 'succeeded')).toBe(applied)
    }
  })
  it.each([[false, ':slides'], [true, ':save-slides']] as const)(
    'waits for %s GLX save choice at %s in both the original plan and its revision', (save, suffix) => {
      const author = { ...slideAuthor, output: { path: script, slides: save ? { ...slides, save } : slides } }
      const graph = compileWorkflowPlan({ tasks: [author, reader] })
      const id = workflowTaskIdentity(author.name)
      const calls = graph.nodes.flatMap(node => node.kind === 'tool' ? [node.call.name] : [])
      expect(calls).toEqual(save ? ['file.save', 'project.edit', 'file.save'] : ['file.save', 'project.edit'])
      const dependencies = [id, id + suffix]
      expect(graph.nodes.at(-1)!.needs).toEqual(dependencies)
      const revised = resolveWorkflowDefinition({ action: 'revise', revision: 1, reason: '核对最终作品', plan: { tasks: [reader] } }, graph)!
      expect(revised.nodes[0]!.needs).toEqual(dependencies)
    })
  it('keeps a saved Slides task from an older graph as an available dependency after revision', () => {
    const id = workflowTaskIdentity(slideAuthor.name)
    const graph = compileWorkflowPlan({ tasks: [{ ...slideAuthor, output: { path: script, slides: { ...slides, save: true } } }] })
    const previous = validateWorkflowDefinition({ ...graph, nodes: graph.nodes.filter(node => node.kind !== 'tool' || node.call.name !== 'view.check') })
    const revised = resolveWorkflowDefinition({ action: 'revise', revision: 1, reason: '复核已保存的作品', plan: { tasks: [reader] } }, previous)!
    expect(revised.nodes[0]!.needs).toEqual([id, id + ':save-slides'])
  })
  it.each([
    { present: [] },
    { present: ['choice'] },
    { present: ['reveal'] },
    { present: ['reveal', 'choice'] },
  ])('checks only the requested interactions in the saved preview, in order: $present', async ({ present }) => {
    const steps = present.map(kind => ({ action: 'click', target: { label: kind === 'reveal' ? '下一步' : '提交选择' }, expect: { text: kind } }))
    const check = { name: 'view.check', input: { project: slides.project, path: slides.firstPage, purpose: 'required', steps } }
    const graph = createWorkflow(compileWorkflowPlan({ tasks: [
      { ...slideAuthor, output: { path: script, slides: { ...slides, save: true } }, ...(steps.length && { check }) }, reader,
    ] }))
    const authorId = workflowTaskIdentity(slideAuthor.name)
    for (const suffix of ['', ':save', ':slides', ':save-slides']) graph.nodes[authorId + suffix]!.status = 'succeeded'
    const output = () => undefined
    const clicks: string[] = []
    if (steps.length) {
      const frontier = { ready: graph.definition.nodes.filter(node => graph.nodes[node.id]!.status === 'pending'
        && node.needs?.every(key => graph.nodes[key]!.status === 'succeeded') !== false) }
      expect(frontier.ready.map(node => node.id)).toEqual([authorId + ':check'])
      const node = frontier.ready[0]!
      if (node.kind !== 'tool') throw new Error('Expected a playback check')
      const input = viewCheckInputSchema.parse(resolveWorkflowInput(node.call.input, output))
      expect(input).toMatchObject({ path: slides.firstPage, purpose: 'required' })
      const elements = steps.map(({ target }, i) => ({ ...target, text: target.label, role: 'button', handle: present[i] }))
      const result = await executeViewCheck(input, async () => ({ kind: 'read', data: { elements } }), async (_index, tool, target) => {
        expect(tool).toBe('view.click')
        clicks.push(target.handle)
        return { kind: 'read', data: { actionReceipt: { dispatch: 'dispatched', application: 'applied', observation: 'complete' },
          elements: [...elements, { text: target.handle, role: 'status', label: target.handle }] } }
      }, () => null)
      settleWorkflowTool(graph.nodes[node.id]!, { callId: node.id, providerCallId: node.id, requestId: 'workflow:1',
        call: { name: node.call.name, input }, state: 'returned', result }, 1)
      expect(graph.nodes[node.id]!.status).toBe('succeeded')
    }
    expect(clicks).toEqual(present)
    expect(graph.definition.nodes.filter(node => graph.nodes[node.id]!.status === 'pending' && node.needs?.every(key => graph.nodes[key]!.status === 'succeeded') !== false).map(node => node.id)).toEqual([workflowTaskIdentity(reader.name)])
  })
  it('reports an incompatible Slides manuscript at planning time and accepts a .markdown source', () => {
    const compile = (path: string, format: 'json' | 'text') => compileWorkflowPlan({
      tasks: [{ ...slideAuthor, output: { path, format, slides } }],
    })
    expect(() => compile('呈现.txt', 'text')).toThrow(/\.md/)
    expect(() => compile('呈现.md', 'json')).toThrow(/text/)
    expect(compile('呈现.markdown', 'text').nodes).toContainEqual(expect.objectContaining({
      call: expect.objectContaining({ name: 'project.edit', input: expect.objectContaining({ pagesFrom: { $artifact: { node: workflowTaskIdentity(slideAuthor.name), name: '呈现.markdown' } } }) }),
    }))
  })
  it('hands off the declared page as one native reply with its own materials and a separate publication', () => {
    const page = { name: '网页', task: '按原始数据自由创作', output: { path: '展览/入口.HTML' } }
    const compiled = compileWorkflowPlan({ materials: ['本期.csv'], tasks: [page] })
    const [author, save] = validateWorkflowDefinition(compiled).nodes
    expect(author).toMatchObject({ kind: 'worker', singlePass: true,
      delegation: { delivery: 'text', sources: ['本期.csv'] } })
    if (author.kind !== 'worker') throw new Error()
    expect(workflowTextProduct(author)).toBe(page.output.path)
    expect(author.task).not.toContain('写好候选文件')
    expect(plannedWorkflowProduct(compiled, save)).toEqual({ file: page.output.path, format: 'text' })
    const next = compileWorkflowPlan({ tasks: [{ name: '附注', task: '据实列出变化', after: [page.name] }] }, compiled)
    expect(next.nodes[0].needs).toEqual([author.id, save.id])
    for (const task of [{ ...page, skills: ['demo'] }, { ...page, capabilityProfile: 'glx' as const },
      { ...page, executor: { kind: 'acp' as const, agentId: 'codex' as const } }]) {
      const [worker] = compileWorkflowPlan({ tasks: [task] }).nodes
      expect(worker).not.toHaveProperty('singlePass')
      expect(worker).toMatchObject({ delegation: { delivery: 'files', outputs: [page.output.path] } })
    }
  })
  it('uses declared text for any source name and keeps the file path when the format is omitted', () => {
    const paths = ['presentation.css', 'story.js', 'README.md', 'analysis.txt', 'LICENSE']
    const tasks = paths.map(path => ({ name: path, task: '创作', output: { path, format: 'text' as const } }))
    const direct = compileWorkflowPlan({ tasks })
    const fileBased = compileWorkflowPlan({ tasks: tasks.map(task => ({ ...task, output: { path: task.output.path } })) })
    for (const path of paths) {
      const worker = (graph: typeof direct) => graph.nodes.find(node => node.id === workflowTaskIdentity(path))
      expect(worker(direct)).toMatchObject({ singlePass: true, product: { file: path, format: 'text' },
        delegation: { delivery: 'text' } })
      expect(worker(fileBased)).toMatchObject({ delegation: { delivery: 'files', outputs: [path] } })
    }
  })
  it('exits only after active work settles, preserving receipts and retiring unstarted effects', () => {
    const state = createWorkflow(compileWorkflowPlan(plan))
    const [author, save, sibling] = state.definition.nodes
    state.nodes[author.id] = { status: 'succeeded', runId: 'original', callId: 'publish-1' }
    state.nodes[save.id] = { status: 'failed', failureKind: 'unknown', runId: 'original', callId: 'publish-2' }
    state.nodes[sibling.id] = { status: 'running', callId: 'waiting' }
    expect(() => exitWorkflow(state)).toThrow(/running/)
    state.nodes[sibling.id] = { status: 'pending' }
    const exited = validateWorkflowState(exitWorkflow(state))
    expect(exited).toMatchObject({ status: 'exited', revision: state.revision + 1,
      nodes: { [author.id]: state.nodes[author.id], [save.id]: state.nodes[save.id], [sibling.id]: { status: 'skipped' } } })
    expect(Object.values(exited.nodes).filter(node => node.status === 'pending' || node.status === 'running')).toEqual([])
    expect(state.nodes[sibling.id].status).toBe('pending')
  })
  it('resolves a remaining-task plan against preserved named outputs without asking the model to repeat executed nodes', () => {
    const previous = compileWorkflowPlan(plan)
    const revised = resolveWorkflowDefinition({ action: 'revise', revision: 1, reason: '增加说明',
      plan: { tasks: [{ name: '新增说明', task: '使用已完成收入解释', after: ['收入'] }] } }, previous)!
    expect(revised.nodes).toHaveLength(1)
    expect(revised.nodes[0].needs).toEqual([workflowTaskIdentity('收入'), workflowTaskIdentity('收入') + ':save'])
  })
  it('keeps the pending publication barrier after deferring a started worker product check to it', () => {
    const original = compileWorkflowPlan({ tasks: [plan.tasks[0]] }), state = createWorkflow(original)
    const [worker, save] = original.nodes
    state.nodes[worker!.id].status = 'succeeded'
    const next = { id: 'new-consumer', kind: 'worker' as const, task: 'use revenue', needs: [worker!.id] }
    expect(() => reviseWorkflow(state, { ...original, nodes: [worker!, save!, next] }, state.revision, 'new consumer')).toThrow(/cannot bypass/)
    expect(() => reviseWorkflow(state, { ...original, nodes: [worker!, save!, { ...next, needs: [save!.id] }] },
      state.revision, 'new consumer after save')).not.toThrow()
  })
  it('rejects invalid dependencies and conflicting output paths before any worker can be launched', () => {
    for (const tasks of [
      [{ name: 'a', task: 'A', after: ['missing'] }],
      [{ name: 'a', task: 'A', after: ['b'] }, { name: 'b', task: 'B', after: ['a'] }],
      [{ name: 'a', task: 'A' }, { name: 'a', task: 'B' }],
      [{ name: 'a', task: 'A', output: { path: 'RESULT.JSON' } }, { name: 'b', task: 'B', output: { path: 'result.json' } }],
      [{ name: 'a', task: 'A', output: { path: '../outside.json' } }],
      [{ name: 'a', task: 'A', output: { path: 'summary.txt', requiredKeys: ['x'] } }],
    ]) expect(() => compileWorkflowPlan({ tasks })).toThrow()
  })
  it('resolves a named sealed file from its receipt regardless of array position and refuses mismatched output', () => {
    const receipt = { kind: 'read', data: { status: 'ready', job: 'delegate-one', terminal: true, snapshot: {
      status: 'ready', jobId: 'delegate-one', candidateComplete: true, outputNames: ['result.json'],
      artifacts: [{ name: 'dependency.csv', source: delegationArtifactSource('delegate-one', 'dependency.csv') },
        { name: 'result.json', source: delegationArtifactSource('delegate-one', 'result.json') }],
    } } }
    expect(resolveWorkflowInput({ source: { $artifact: { node: 'a', name: 'result.json' } } }, () => receipt))
      .toEqual({ source: delegationArtifactSource('delegate-one', 'result.json') })
    expect(() => resolveWorkflowInput({ $artifact: { node: 'a', name: 'guessed.json' } }, () => receipt)).toThrow()
    expect(() => validateWorkflowDefinition({ schemaVersion: 2, name: 'bad', nodes: [
      { id: 'a', kind: 'worker', task: 'A' }, { id: 'b', kind: 'tool', call: { name: 'file.save', input: { source: { $artifact: { node: 'a' } } } } },
    ] })).toThrow('outside its transitive dependencies')
  })
  it('checks actual JSON shape instead of treating any produced file as a successful business result', () => {
    const contract = { file: 'result.json', format: 'json' as const, requiredKeys: ['rows', 'total'] }
    for (const content of ['not JSON', '[]', '{"items":[]}', '```json\n{}\n```']) {
      expect(() => validateWorkflowProduct(contract, content)).toThrow()
    }
    expect(() => validateWorkflowProduct(contract, '{"rows":[],"total":-50}')).not.toThrow()
  })
  it('rejects advanced required-key contracts without an explicit JSON format before execution', () => {
    for (const product of [
      { file: 'report.json', requiredKeys: ['required'] },
      { file: 'report.json', format: 'text' as const, requiredKeys: ['required'] },
    ]) {
      expect(workflowProductSchema.safeParse(product).success).toBe(false)
      const definition = { schemaVersion: 2, name: 'invalid contract', nodes: [
        { id: 'worker', kind: 'worker', task: 'Produce the candidate', product,
          delegation: { delivery: 'files', outputs: ['report.json'] } },
      ] }
      expect(() => resolveWorkflowDefinition({ action: 'start', definition })).toThrow(/requiredKeys/)
      expect(() => validateWorkflowDefinition(definition)).toThrow(/requiredKeys/)
      expect(() => validateWorkflowProduct(product, '{}')).toThrow(/requiredKeys/)
    }
    // A formatless binary product remains a valid original-byte delivery.
    expect(() => validateWorkflowDefinition({ schemaVersion: 2, name: 'binary', nodes: [
      { id: 'binary', kind: 'worker', task: 'Produce the archive', product: { file: 'result.zip' },
        delegation: { delivery: 'files', outputs: ['result.zip'] } },
    ] })).not.toThrow()
    expect(() => validateWorkflowProduct({ file: 'notes.txt', format: 'text' }, 'ordinary text')).not.toThrow()
    expect(() => validateWorkflowProduct({ file: 'result.zip', requiredKeys: [] }, '')).not.toThrow()
  })
  it('keeps full graph details opt-in while retaining the validated advanced input contract', () => {
    const disclosed = JSON.stringify(workflowTool.inputSchema)
    expect(disclosed).toContain('requiredKeys')
    expect(disclosed).not.toContain('outputs 和 sources')
    expect(JSON.stringify(workflowAdvancedInputSchema)).toContain('outputs 和 sources')
    expect(disclosed.length).toBeLessThan(JSON.stringify(workflowAdvancedInputSchema).length)
    expect(ordinaryTools.map(tool => tool.name)).not.toContain(workflowTool.name)
    expect(disclosed).toContain('"const":"creation"')
  })
})
