// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observeRemediationModelPolicy, observeRemediationPlanning, observeRemediationQuality,
  readCreationRemediationExpectations, type CreationRemediationExpectations } from '../e2e/helpers/creationRemediationPolicy20261111'
import { readNavigationPosteriorPlan } from '../e2e/helpers/navigationPosteriorPlan'

const expected: CreationRemediationExpectations = {
  policy: 'remediation-small', root: { model: 'gpt-6-luna', effort: 'high' },
  planning: { required: true, title: '雨水', filename: '策划.md', minCharacters: 100 },
  quality: { criteria: '完整正文、原生标题、可见布局、预算与选择保留', checks: ['content', 'visual'], maxRepairs: 1, requireInteractionReview: true },
  authoring: { allRootsNativeText: true, minNativeObjectsPerRoot: 2, minBodyCharacters: 20 },
  posterior: { representativeRootIndices: [0, 1, 2], maxRequiredRoots: 3,
    requiredEvidence: ['navigation', 'over-budget-retains-selection', 'budget-change-retains-selection', 'suggestion-input'] },
}
const frozen = (model = 'gpt-6-luna', effort = 'high') => ({ model, parameters: { reasoning: { effort } },
  connection: { id: 'authorized-owner', revision: 4, provider: 'openai', protocol: 'chatgpt-responses', auth: { kind: 'oauth' } } })
const prompt = '/workflow\n制作三页雨水课件'
const tree = () => ({ rootRunId: 'root', rootRuns: [{ runId: 'root' }], runs: [
  { runId: 'root', input: { instruction: '制作三页雨水课件', originalInstruction: prompt, orchestration: 'workflow', selection: frozen(),
    compressionSelection: frozen('gpt-6-luna', 'low'), nativeConcurrencyLimit: 4 }, requests: [{ requestId: 'root-r', state: 'completed', actualModel: 'gpt-6-luna' }] },
  { runId: 'child', delegatedBy: { runId: 'root' }, input: { selection: frozen('gpt-6.1-sol', 'medium'),
    compressionSelection: frozen('gpt-6-luna', 'low'), nativeConcurrencyLimit: 4 },
  requests: [{ requestId: 'child-r', state: 'completed', actualModel: 'gpt-6.1-sol', selection: { model: 'gpt-6.1-sol', connectionId: 'authorized-owner', provider: 'openai' } }] },
], jobs: [{ runId: 'child', executionKind: 'readonly', requestId: 'review-r', jobId: 'review', configuredModel: 'gpt-6.1-sol',
  actualModel: 'gpt-6.1-sol', connectionId: 'authorized-owner', status: 'ready' }] })
const configured = { connectionId: 'authorized-owner', nativeConcurrencyLimit: 4 }

describe('new remediation acceptance boundaries', () => {
  it('retains legacy absence and validates the distinct root policies', () => {
    expect(readCreationRemediationExpectations(undefined, 24)).toBeUndefined()
    expect(readCreationRemediationExpectations(expected, 3)).toEqual(expected)
    expect(() => readCreationRemediationExpectations(expected, 24)).toThrow(/root count/)
    expect(() => readCreationRemediationExpectations({ ...expected, root: { model: 'gpt-6.1-sol', effort: 'high' } }, 3)).toThrow(/model/)
  })
  it('allows a child own frozen model/effort and checks its actual provider identity', () => {
    const records = tree()
    expect(observeRemediationModelPolicy(records, expected, prompt, configured).violations).toEqual([])
    records.runs[1].requests[0].actualModel = 'gpt-6-luna'
    expect(observeRemediationModelPolicy(records, expected, prompt, configured).violations).toContain('Provider model differs from this run selection: child-r')
  })
  it('rejects slash rewriting, a second root and an alternate connection independently', () => {
    const records = tree()
    records.runs[0].input.instruction = prompt
    records.rootRuns.push({ runId: 'second-root' })
    records.runs[1].input.selection.connection.id = 'other'
    const violations = observeRemediationModelPolicy(records, expected, prompt, configured).violations.join('\n')
    expect(violations).toContain('normalized instruction'); expect(violations).toContain('Exactly one original root')
    expect(violations).toContain('existing authorized GPT OAuth')
  })
  it('requires complete consumed quality contracts and real independent outcomes', () => {
    const input = { requirements: expected.quality, review: { ...expected.quality, checks: ['content', 'visual', 'interaction'] } }
    const records = { runs: [{ runId: 'root', workflow: { definition: { nodes: [{ id: 'candidate', call: { name: 'workflow.candidate', input } }] } }, tools: [
      { callId: 'candidate', call: { name: 'workflow.candidate', input }, result: { kind: 'read', data: { candidate: { id: 'sealed' } } } },
      { callId: 'review', call: { name: 'workflow.review-gate', input: { mode: 'review' } }, result: { kind: 'read', data: { next: 'accept', verdict: 'pass', checked: ['content', 'visual', 'interaction'] } } },
      { callId: 'delivery', call: { name: 'workflow.review-gate', input: { mode: 'delivery' } }, result: { kind: 'read', data: { status: 'ready-to-save', quality: 'necessary-conditions-passed' } } },
    ] }] }
    expect(observeRemediationQuality(records, expected).violations).toEqual([])
    input.requirements = { ...expected.quality, criteria: expected.quality.criteria.replace('、', '，') }
    const punctuationOnly = observeRemediationQuality(records, expected)
    expect(punctuationOnly.violations).toEqual([])
    expect(punctuationOnly.criteriaComparison.presentationDifferences).toHaveLength(2)
    input.requirements = { ...expected.quality, criteria: expected.quality.criteria.replace('原生标题', '') }
    expect(observeRemediationQuality(records, expected).violations.join('\n')).toContain('omitted or weakened')
    input.requirements = expected.quality
    records.runs[0].tools[1].result.data.checked = ['content']
    expect(observeRemediationQuality(records, expected).violations).toEqual([
      'No actual accepted independent visual result was consumed', 'No actual accepted independent interaction result was consumed'])
    input.requirements = { ...expected.quality, criteria: 'producer-selected shortened criteria' }
    expect(observeRemediationQuality(records, expected).violations.join('\n')).toContain('omitted or weakened')
  })
  it('reads an actual substantive saved Markdown instead of accepting a model summary', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'remediation-policy-'))
    try {
      expect(observeRemediationPlanning(workspace, expected).violations).toHaveLength(1)
      const text = '# 雨水\n\n## 目标\n' + '理解校园径流、成本和适用条件。'.repeat(9) + '\n## 页面与职责\n正文原生可编辑，整课导航和预算功能分别有明确责任。\n'
      writeFileSync(join(workspace, '策划.md'), text)
      const actual = observeRemediationPlanning(workspace, expected)
      expect(actual.violations).toEqual([]); expect(actual.files[0].text).toBe(text); expect(actual.files[0].sha256).toHaveLength(64)
    } finally { rmSync(workspace, { recursive: true, force: true }) }
  })
  it('accepts observed retained-value/selection assertions and still bounds page indices', () => {
    const plan = { description: 'Observed budget and actual choice', steps: [{ label: 'lower budget', action: 'fill',
      target: { label: '预算' }, value: '5000', evidence: 'budget-change-retains-selection',
      expectValues: [{ target: { label: '预算' }, value: '5000' }],
      expectAttributes: [{ target: { role: 'button', name: '铺透水砖' }, name: 'aria-pressed', value: 'true' }], expectRootIndex: 1 }] }
    expect(readNavigationPosteriorPlan(plan, 3).steps[0].expectValues?.[0].value).toBe('5000')
    expect(() => readNavigationPosteriorPlan(plan, 1)).toThrow(/outside/)
  })
})
