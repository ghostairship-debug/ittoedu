import { appendFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { hostTool, langGraphHostRecord } from './langGraphHostFixture20261110'

async function main() {
  const [mode, directory] = process.argv.slice(2)
  const store = new ExecutionRunStore(path.join(directory, 'runs'))
  const record = mode.startsWith('crash') ? langGraphHostRecord(directory, [hostTool('effect'), hostTool('after', ['effect'])], 'cold-graph')
    : (await store.read('cold-graph'))!
  const workflow = record.workflow!
  const save = async () => { record.version++; await store.save(record) }
  if (mode.startsWith('crash')) await save()
  const result = await new LangGraphWorkflowHost(store).run({ workflow,
    checkpointOwnerRunId: workflow.runtime!.ownerRunId, threadId: workflow.runtime!.threadId, signal: new AbortController().signal,
    resolveOutput: () => undefined,
    skipNode: async (node, reason) => { Object.assign(workflow.nodes[node.id], { status: 'skipped', reason }); await save() },
    executeNode: async node => {
      const current = workflow.nodes[node.id]
      if (current.status === 'running') {
        await appendFile(path.join(directory, 'queries.txt'), `${current.callId}\n`)
        const receipt = record.tools.find(tool => tool.callId === current.callId && tool.state === 'returned')
        if (receipt) { current.status = 'succeeded'; await save() }
        // An admitted effect without a reliable receipt stays unknown. It is
        // never executed again, including after another process restart.
        return
      }
      const callId = `stable:${node.id}:${current.attempt ?? 0}`
      Object.assign(current, { status: 'running', callId, runId: record.runId, startedAt: Date.now() })
      record.tools.push({ callId, providerCallId: callId, requestId: 'host', origin: 'host',
        call: node.kind === 'tool' ? node.call : { name: 'worker', input: {} }, state: 'executing' })
      await save()
      if (node.id === 'effect') {
        await appendFile(path.join(directory, 'effects.txt'), `${callId}\n`)
        if (mode === 'crash-unknown') process.exit(72)
      }
      const receipt = record.tools.find(tool => tool.callId === callId)!
      Object.assign(receipt, { state: 'returned', result: { kind: 'read', data: { originalReceipt: callId, privatePayload: 'original-business-body' } } })
      Object.assign(current, { status: 'succeeded', finishedAt: Date.now() })
      await save()
      if (node.id === 'effect' && mode === 'crash-receipt') process.exit(71)
    },
  })
  workflow.status = result.status === 'completed' ? 'completed' : 'paused'
  await save()
  const effects = (await readFile(path.join(directory, 'effects.txt'), 'utf8')).trim().split('\n')
  await writeFile(path.join(directory, 'recovery-result.json'), JSON.stringify({ result, effects, nodes: workflow.nodes }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
