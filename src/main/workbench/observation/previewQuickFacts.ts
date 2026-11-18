import type { ObservationResult, PreviewObservationIssue, PreviewQuickFacts } from '../../../shared/workbench/toolPorts'

/** Condense facts already collected by the capture owner. No second DOM read or image capture. */
export function previewQuickFacts(input: {
  readyState?: string
  issues?: readonly PreviewObservationIssue[]
  runtimeDiagnostics?: ObservationResult['runtimeDiagnostics']
  renderedContent?: ObservationResult['renderedContent']
  errors?: readonly { level: 'warning' | 'error'; message: string }[]
}): PreviewQuickFacts {
  const issues: PreviewObservationIssue[] = []
  for (const diagnostic of input.runtimeDiagnostics ?? []) {
    if (diagnostic.status !== 'failed' && diagnostic.status !== 'partial') continue
    const message = diagnostic.issues.find(issue => issue.impact === 'instance')?.message ?? diagnostic.issues[0]?.message
    issues.push({ kind: 'component-runtime', target: diagnostic.instanceId, status: diagnostic.status,
      ...(message ? { message: message.slice(0, 180) } : {}) })
  }
  const observed = input.issues ?? []
  issues.push(...observed.filter(issue => issue.kind !== 'font-fallback'))
  for (const text of input.renderedContent?.texts ?? []) {
    if (text.clipped && !text.uncertain && text.text.trim()) issues.push({ kind: 'clipped-text', target: text.text.slice(0, 120) })
  }
  for (const error of input.errors ?? []) {
    if (error.level === 'error') issues.push({ kind: 'runtime-error', message: error.message.slice(0, 180) })
  }
  issues.push(...observed.filter(issue => issue.kind === 'font-fallback'))
  const unique = [...new Map(issues.map(issue => [JSON.stringify(issue), issue])).values()]
  const limit = 12
  return { render: 'captured', ...(input.readyState ? { readyState: input.readyState } : {}), issues: unique.slice(0, limit),
    ...(unique.length > limit ? { omittedIssues: unique.length - limit } : {}) }
}
