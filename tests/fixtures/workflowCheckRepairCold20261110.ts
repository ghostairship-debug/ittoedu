import { appendFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { ExecutionRunStore } from '../../src/main/workbench/execution/ExecutionRunStore'
import { LangGraphWorkflowHost } from '../../src/main/workbench/execution/LangGraphWorkflowHost'
import { repairWorkflowChecks } from '../../src/main/workbench/execution/workflowRepair'
import { validateWorkflowState } from '../../src/main/workbench/execution/workflowGraph'
import { langGraphHostRecord } from './langGraphHostFixture20261110'

async function main() {
  const [mode, directory] = process.argv.slice(2), store = new ExecutionRunStore(path.join(directory, 'runs'))
  const record = mode.startsWith('crash') ? langGraphHostRecord(directory, [
    { id: 'saved', kind: 'tool', call: { name: 'artifact.save', input: {} } },
    { id: 'failed', kind: 'tool', needs: ['saved'], call: { name: 'file.read', input: { path: 'missing.txt' } } },
    { id: 'after', kind: 'tool', needs: ['failed'], call: { name: 'file.read', input: { path: 'source.txt' } } },
  ], 'cold-repair') : (await store.read('cold-repair'))!
  const save = async () => { record.version++; await store.save(record) }
  if (mode.startsWith('crash')) {
    record.workflow!.nodes.saved = { status: 'succeeded', runId: record.runId, callId: 'saved-original' }
    record.workflow!.nodes.failed = { status: 'failed', runId: record.runId, callId: 'failed-original', error: 'Missing source' }
    record.tools.push({ callId: 'failed-original', providerCallId: 'failed-original', requestId: 'workflow:1', origin: 'host',
      call: { name: 'file.read', input: { path: 'missing.txt' } }, state: 'returned', result: { kind: 'error', code: 'file-not-found', message: 'Missing source' } })
    record.workflow = repairWorkflowChecks(record.workflow!, { action: 'revise', revision: 1, reason: 'Use the actual source',
      repairs: [{ node: 'failed', call: { name: 'file.read', input: { path: 'source.txt' } } }] }, new Map([[record.runId, record]]))
    await writeFile(path.join(directory, 'source.txt'), 'original source bytes')
    await save()
    if (mode === 'crash-accepted') process.exit(73)
  }
  const workflow = validateWorkflowState(record.workflow); record.workflow = workflow
  const result = await new LangGraphWorkflowHost(store).run({ workflow,
    checkpointOwnerRunId: workflow.runtime!.ownerRunId, threadId: workflow.runtime!.threadId, signal: new AbortController().signal,
    resolveOutput: () => undefined,
    skipNode: async () => { throw new Error('No historical relabeling is allowed') },
    executeNode: async node => {
      if (node.id === 'saved' || node.id === 'failed') throw new Error('An old operation was replayed')
      const current = workflow.nodes[node.id], callId = `stable:${node.id}:0`
      const old = record.tools.find(tool => tool.callId === current.callId)
      if (current.status === 'running') {
        if (old?.state === 'returned') { current.status = 'succeeded'; await save() }
        return
      }
      Object.assign(current, { status: 'running', callId, runId: record.runId })
      record.tools.push({ origin: 'host', callId, providerCallId: callId, requestId: 'workflow:2',
        call: node.kind === 'tool' ? node.call : { name: 'unreachable', input: {} }, state: 'executing' })
      await save()
      const bytes = await readFile(path.join(directory, 'source.txt'), 'utf8')
      await appendFile(path.join(directory, 'reads.txt'), `${callId}\n`)
      if (mode === 'crash-unknown' && node.id.startsWith('repair:')) process.exit(74)
      Object.assign(record.tools.at(-1)!, { state: 'returned', result: { kind: 'read', data: { text: bytes } } })
      Object.assign(current, { status: 'succeeded' }); await save()
      if (mode === 'crash-receipt' && node.id.startsWith('repair:')) process.exit(71)
    },
  })
  workflow.status = result.status; await save()
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({ result, workflow,
    reads: (await readFile(path.join(directory, 'reads.txt'), 'utf8')).trim().split('\n') }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
