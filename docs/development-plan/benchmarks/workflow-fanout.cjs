// Run from the repository root with node --require tsx/cjs. Only the scheduling,
// input handoff and Studio compiler are real. Workers and file.save are simulated.
// Set AI_SCRATCH to an isolated directory for this run.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const load = file => require(path.resolve(process.cwd(), file + '.ts'))
const { compileWorkflowPlan } = load('src/core/tools/WorkflowIntent')
const { legacyBoard } = load('tests/fixtures/legacyStudioBoards')
const { studioDeliverySelection, compileStudioPlan } = load('src/shared/workbench/studioPlan')
const { langGraphHostRecord } = load('tests/fixtures/langGraphHostFixture20261110')
const execution = file => load('src/main/workbench/execution/' + file)
const { ExecutionRunStore } = execution('ExecutionRunStore')
const { LangGraphWorkflowHost } = execution('LangGraphWorkflowHost')
const { isolatedWorkflowHandoff, workflowOutputValue } = execution('workflowExecution')

async function main() {
  const dir = fs.mkdtempSync(path.join(process.env.AI_SCRATCH, 'graph-'))
  const store = new ExecutionRunStore(path.join(dir, 'runs'))
  const definition = compileWorkflowPlan({ tasks: [
    { name: '核查', task: '核对同一批数据' },
    { name: '简报', task: '据核查结论编写简报', after: ['核查'], output: { path: '简报.docx' } },
    { name: '演示', task: '据核查结论制作演示', after: ['核查'], output: { path: '演示.pptx' } }
  ] })
  const record = langGraphHostRecord(dir, definition.nodes)
  const { workflow, runId } = record, sources = new Map([[runId, record]])
  const calls = [], reads = [], saves = []
  const save = async () => { record.version++; await store.save(record) }
  await save()
  const result = await new LangGraphWorkflowHost(store).run({
    workflow, checkpointOwnerRunId: runId, threadId: workflow.runtime.threadId,
    signal: new AbortController().signal, resolveOutput: id => workflowOutputValue(workflow, id, sources),
    skipNode: async () => assert.fail('unexpected skip'),
    executeNode: async node => {
      calls.push(node.label)
      const state = workflow.nodes[node.id]
      if (node.kind === 'worker' && node.product) {
        const deps = isolatedWorkflowHandoff(record, node, sources).current.inputs.dependencies
        const [one] = Object.values(deps)
        assert.equal(Object.keys(deps).length, 1)
        assert.equal(one.output, '模拟核查结果 42')
        reads.push(node.label)
      } else if (node.kind === 'tool') {
        assert.equal(node.call.name, 'file.save')
        assert.equal(workflow.nodes[node.call.input.source.$artifact.node].status, 'succeeded')
        saves.push(node.call.input.destination)
      }
      Object.assign(state, { status: 'succeeded', runId, callId: node.id,
        output: node.label === '核查' ? '模拟核查结果 42' : { mock: true } })
      await save()
    }
  })
  assert.equal(result.status, 'completed')
  assert.equal(calls.filter(x => x === '核查').length, 1)
  assert.deepEqual(reads.sort(), ['演示', '简报'])
  assert.deepEqual(saves.sort(), ['演示.pptx', '简报.docx'])
  const { plan } = legacyBoard('app'), delivery = studioDeliverySelection(plan)
  const html = plan.nodes.find(x => x.kind === 'html')
  const saveCount = selection => compileStudioPlan({ ...plan, delivery: selection }).nodes
    .filter(x => x.call?.name === 'file.save').length
  const app = { template: plan.name, html: html.label, defaultSelected: delivery.nodes,
    defaultSaves: saveCount(delivery), explicitHtmlSaves: saveCount({ ...delivery, nodes: [html.id] }) }
  const output = { status: result.status, simulated: 'workers and file.save', calls, reads, saves, app }
  console.log(JSON.stringify(output, null, 2))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
