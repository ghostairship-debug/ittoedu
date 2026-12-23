import { useEffect, useState } from 'react'
import type { ExecutionRunRecord } from '../../shared/workbench/execution'
import type { ExecutionDesktopAPI } from '../../shared/workbench/executionDesktop'

// Only read the settled run ledger. Job receipts shown to the model omit provider usage.
export function StudioRunUsage({ run, api }: { run: ExecutionRunRecord; api: Pick<ExecutionDesktopAPI, 'run'> }) {
  const [summary, setSummary] = useState('')
  useEffect(() => {
    let live = true
    async function collect() {
      let requests = 0, tokens = 0, reported = 0, tools = 0, actions = 0, images = 0, missing = 0
      function count(record: ExecutionRunRecord) {
        for (const request of record.requests) {
          requests++
          const input = request.usage?.inputTokens ?? request.inputTokens
          const output = request.usage?.outputTokens ?? request.outputTokens
          const total = request.usage?.totalTokens ?? (input != null && output != null ? input + output : undefined)
          if (total != null) { tokens += total; reported++ }
        }
        for (const tool of record.tools) {
          if (tool.notInvokedReason || tool.state === 'pending') continue
          if (tool.call.name === 'image.generate' || tool.call.name === 'image.edit') images++
          else if (tool.origin === 'host') actions++
          else tools++
        }
      }
      count(run)
      const seen = new Set<string>()
      for (const definition of run.workflow!.definition.nodes) {
        const node = run.workflow!.nodes[definition.id]
        if (definition.kind !== 'worker' || node?.runId !== run.runId || !node.jobId) continue
        if (!node.childRunId) { missing++; continue }
        if (seen.has(node.childRunId)) continue
        seen.add(node.childRunId)
        const child = await api.run(node.childRunId).catch(() => null)
        if (!live) return
        if (child?.delegatedBy?.runId === run.runId && child.delegatedBy.jobId === node.jobId) count(child)
        else missing++
      }
      const usage = reported ? ` · 已报告 ${tokens.toLocaleString()} token${reported < requests ? '（部分）' : ''}` : ''
      setSummary(`本次主任务及直接子任务 · ${requests || !missing ? requests + ' 次模型请求' : '模型请求数未知'}${usage}`
        + ` · 模型调用工具 ${tools} 次 · 软件操作 ${actions} 次 · 生图及改图 ${images} 次`
        + (missing ? `（未计入 ${missing} 个子任务）` : ''))
    }
    void collect()
    return () => { live = false }
  }, [api, run])
  return summary || '正在读取本次用量…'
}
