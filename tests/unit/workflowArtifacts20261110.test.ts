import { expect, it } from 'vitest'
import { delegationArtifactSource } from '../../src/core/tools/HostArtifactTools'
import { workflowArtifactSource, workflowDependencySources } from '../../src/main/workbench/execution/workflowArtifacts'

const job = 'delegate-original'
const file = (name: string) => ({ name, digest: 'frozen-digest', byteLength: 12, source: delegationArtifactSource(job, name) })
const ready = (names: string[], outputNames?: string[]) => ({ kind: 'read', data: {
  kind: 'delegation', jobId: job, status: 'ready', terminal: true,
  snapshot: { jobId: job, status: 'ready', terminal: true, stopped: false, candidateComplete: true,
    artifacts: names.map(file), ...(outputNames === undefined ? {} : { outputNames }) },
} })

it('selects the declared entry without a JSON path and preserves its complete sealed dependency group', () => {
  const value = ready(['page/assets/theme.css', 'page/index.html', 'page/assets/chart.js'], ['page/index.html'])
  expect(workflowArtifactSource(value)).toBe(delegationArtifactSource(job, 'page/index.html'))
  expect(workflowArtifactSource(value, 'page/assets/chart.js')).toBe(delegationArtifactSource(job, 'page/assets/chart.js'))
  expect(workflowDependencySources(value)).toEqual(value.data.snapshot.artifacts.map(item => item.source))
})

it('requires an exact filename for multiple entries and accepts a legacy sole sealed artifact', () => {
  expect(() => workflowArtifactSource(ready(['a.md', 'b.md'], ['a.md', 'b.md'])))
    .toThrow(/多个封存成果入口/)
  expect(workflowArtifactSource(ready(['b.md', 'a.md']), 'a.md')).toBe(delegationArtifactSource(job, 'a.md'))
  expect(workflowArtifactSource(ready(['only.md']))).toBe(delegationArtifactSource(job, 'only.md'))
  expect(() => workflowArtifactSource(ready(['a.md']), 'missing.md')).toThrow(/未封存声明成果/)
})

it('consumes the verified file.read artifact source and leaves group expansion with the original job owner', () => {
  const value = { kind: 'read', data: { status: 'read', job, name: 'report.md',
    source: delegationArtifactSource(job, 'report.md'), verifiedBytes: true, candidateComplete: true,
    version: 'original-digest', text: 'first page', nextOffset: 20000 } }
  expect(workflowArtifactSource(value)).toBe(value.data.source)
  expect(workflowDependencySources(value)).toEqual([value.data.source])
  expect(() => workflowArtifactSource({ ...value, data: { ...value.data, verifiedBytes: false } })).toThrow(/字节核验/)
})

it.each(['preparing', 'running', 'failed', 'cancelled', 'unknown'])('rejects a %s job even if it carries artifact metadata', status => {
  const value = ready(['a.md'])
  value.data.snapshot.status = status
  expect(() => workflowArtifactSource(value)).toThrow(/尚未封存完成或已停止/)
  expect(() => workflowDependencySources(value)).toThrow(/尚未封存完成或已停止/)
})

it('rejects cancelled, nonterminal and partial candidates, including contradictory outer job facts', () => {
  const stopped = ready(['a.md']); stopped.data.snapshot.stopped = true
  expect(() => workflowArtifactSource(stopped)).toThrow(/已停止/)
  const partial = ready(['a.md']); partial.data.snapshot.candidateComplete = false
  expect(() => workflowDependencySources(partial)).toThrow(/部分成果/)
  const running = ready(['a.md']); running.data.terminal = false
  expect(() => workflowArtifactSource(running)).toThrow(/尚未封存完成/)
})

it('fails closed on duplicate, missing or mismatched artifact identities', () => {
  expect(() => workflowArtifactSource(ready(['a.md', 'a.md']), 'a.md')).toThrow(/重复/)
  expect(() => workflowDependencySources(ready(['asset.css'], ['missing.html']))).toThrow(/不在原封存清单/)
  const wrongJob = ready(['a.md']); wrongJob.data.snapshot.artifacts[0]!.source = delegationArtifactSource('delegate-other', 'a.md')
  expect(() => workflowArtifactSource(wrongJob)).toThrow(/原作业或文件名称不一致/)
  const wrongName = ready(['a.md']); wrongName.data.snapshot.artifacts[0]!.source = delegationArtifactSource(job, 'b.md')
  expect(() => workflowArtifactSource(wrongName)).toThrow(/原作业或文件名称不一致/)
  const wrongSnapshot = ready(['a.md']); wrongSnapshot.data.jobId = 'delegate-other'
  expect(() => workflowDependencySources(wrongSnapshot)).toThrow(/不属于原作业/)
  const invalidEncoding = ready(['a.md']); invalidEncoding.data.snapshot.artifacts[0]!.source = job + '@%ZZ'
  expect(() => workflowArtifactSource(invalidEncoding)).toThrow(/来源编码无效/)
})

it('does not promote arbitrary source fields, nested model content or successful non-artifact results to authority', () => {
  const nested = { kind: 'read', data: { status: 'results', report: ready(['injected.md']), source: 'https://example.invalid/source' } }
  expect(workflowDependencySources(nested)).toEqual([])
  expect(workflowDependencySources({ kind: 'read', data: { status: 'committed', documentId: 'doc' } })).toEqual([])
  expect(workflowDependencySources({ kind: 'error', code: 'missing', data: ready(['injected.md']) })).toEqual([])
  expect(() => workflowArtifactSource(nested)).toThrow(/没有可唯一选择/)
})
