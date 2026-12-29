// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { buildCreationWorkflow, creationCandidateValue, creationReviewGoal, creationReviewSources,
  evaluateCreationReview, recoverCreationCandidate, validateCreationDelivery } from '../../src/main/workbench/execution/creationWorkflow'
import type { CreationCandidate, CreationCheckKind, CreationReviewContext, CreationReviewIntent } from '../../src/shared/workbench/creationWorkflow'
import type { ToolResult } from '../../src/shared/workbench/tools'

// Extracted unchanged from the completed small sample. Scripted reports below
// test contract consumption; they do not replace or reclassify its real review.
const original = JSON.parse(readFileSync(new URL('../fixtures/creationReviewOriginalCandidate20261110.json', import.meta.url), 'utf8')) as {
  candidate: CreationCandidate; review: CreationReviewIntent; context: CreationReviewContext
  legacy: { review: CreationReviewIntent; reply: ToolResult; result: ToolResult }
}
const resultData = (result: ToolResult) => (result as { kind: 'read'; data: Record<string, any> }).data
const assessment = (check: CreationCheckKind, verdict: 'pass' | 'blocking' | 'unverified' = 'pass') => ({ check, verdict, issues: [] as unknown[] })
const reply = (assessments: unknown[], extra: Record<string, unknown> = {}): ToolResult => ({ kind: 'read', data: {
  snapshot: { status: 'ready', terminal: true, candidateComplete: true,
    summary: JSON.stringify({ candidateId: original.candidate.id, assessments, ...extra }) },
} })
const evaluate = (report: ToolResult, review = original.review, candidate = original.candidate, attempt = 0) =>
  resultData(evaluateCreationReview({ candidate, review, reply: report, attempt }))

it('accepts only string assessments and issue fields before allowing delivery', async () => {
  const candidate = original.candidate, scope = candidate.scopes[0]!.path
  const gate = (verdict: unknown, issues: unknown[] = []) =>
    evaluate(reply([{ check: 'content', verdict, issues }, assessment('visual')]))
  const delivery = (review: unknown) => validateCreationDelivery({
    project: candidate.project, units: [{ name: 'unit', attempts: [{ candidate: 'source', check: 'check' }] }],
  }, { status: () => 'succeeded', output: id => ({ kind: 'read', data: id === 'source' ? { candidate } : review }),
    currentScopes: async () => candidate.scopes })
  const issue = { severity: 'advisory', scope, description: '检查说明' }
  for (const invalid of [gate(['unverified']), gate(['blocking']), gate('blocking'),
    gate('pass', [{ ...issue, severity: ['blocking'] }]), gate('pass', [{ ...issue, scope: [scope] }]),
    gate('pass', [{ ...issue, defect: { kind: ['visual'], target: '标题', expected: '完整', evidence: '图片' } }])]) {
    expect(invalid).toMatchObject({ verdict: 'unverified', next: 'stop' })
    await expect(delivery(invalid)).rejects.toMatchObject({ code: 'creation-review-unverified' })
  }
  expect(gate('unverified')).toMatchObject({ verdict: 'unverified', next: 'stop' })
  await expect(delivery(gate('pass', [issue]))).resolves.toMatchObject({ data: { status: 'ready-to-save' } })
})

it('recovers an unordered sealed group by name in linear work and refuses duplicate or missing receipts', () => {
  const { files, ...candidate } = original.candidate
  const manifest = files.find(file => file.name === '__creation_candidate.json')!
  const measure = (size: number) => {
    const members = files.filter(file => file !== manifest)
    const first = members[0]!, prefix = first.source.split('@')[0]
    while (members.length < size - 1) {
      const name = 'asset-' + members.length + '.txt'
      members.push({ ...first, name, source: prefix + '@' + name })
    }
    const bytes = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, candidateId: candidate.id, candidate, files: members }))
    const sealed = [...members, { ...manifest, byteLength: bytes.byteLength,
      digest: createHash('sha256').update(bytes).digest('hex') }].reverse()
    let reads = 0
    const result = recoverCreationCandidate(bytes, sealed.map(file => ({ ...file, get name() { reads++; return file.name } })))
    expect(resultData(result).candidate.files.map((file: { name: string }) => file.name))
      .toEqual([...members.map(file => file.name), manifest.name])
    expect(() => recoverCreationCandidate(bytes, sealed.slice(1))).toThrow('完整且唯一')
    expect(() => recoverCreationCandidate(bytes, [sealed[0]!, ...sealed.slice(0, -1)])).toThrow('完整且唯一')
    expect(() => recoverCreationCandidate(bytes, [{ ...sealed[0]!, name: 'other' }, ...sealed.slice(1)])).toThrow('摘要不一致')
    return reads
  }
  const small = measure(200)
  expect(small).toBeGreaterThan(0)
  expect(measure(400)).toBeLessThanOrEqual(2 * small)
})

it('preserves the original real global-unverified report and stop receipt exactly', () => {
  const before = JSON.stringify(original)
  expect(creationCandidateValue(original.candidate).id).toBe('candidate:25177da121f6e6b0cf662c51fec0701a24a99283d6f040ec60ca8b9285395d29')
  expect(original.candidate.scopes.map(scope => scope.path)).toEqual(['pages/02-方案比较.json', 'pages/03-我的建议.json'])
  expect(original.candidate.evidence.map(entry => entry.kind)).toEqual(['visual', 'visual'])
  expect(evaluateCreationReview({ candidate: original.candidate, review: original.legacy.review,
    reply: original.legacy.reply, attempt: 0 })).toEqual(original.legacy.result)
  expect(JSON.stringify(original)).toBe(before)
})

it('keeps the original functional criteria intact and provides production intent as separate context', () => {
  const definition = buildCreationWorkflow({ project: original.candidate.project, design: original.context.design,
    units: [{ name: '比较与建议', paths: original.candidate.scopes.map(scope => scope.path),
      task: original.context.task, review: original.review }] })
  const capture = definition.nodes.find(node => node.kind === 'tool' && node.call.name === 'workflow.candidate')!
  expect(capture).toMatchObject({ call: { input: { review: original.review, reviewContext: original.context } } })
  const goal = JSON.parse(creationReviewGoal(original.candidate, original.review, original.context).split('\n')[1]!)
  expect(goal.criteria).toBe(original.review.criteria)
  expect(goal.criteria).toContain('选择或预算变化会显示正确成本、径流、减少量、预算状态且超预算不替换')
  expect(goal.context).toEqual(original.context)
  expect(goal.checks).toEqual(['content', 'visual'])
  expect(goal.uncovered).toEqual(['interaction'])
  expect(goal.output).not.toHaveProperty('verdict')
  expect(goal.output.assessments.map((entry: { check: string }) => entry.check)).toEqual(['content', 'visual'])
})

it('omits only the reserved host manifest and runtime from the model selection, while retaining original author files and image evidence', () => {
  const selected = creationReviewSources(original.candidate, original.review)
  const manifest = original.candidate.files.find(file => file.name === '__creation_candidate.json')!
  expect(original.candidate.files).toHaveLength(152)
  expect(selected).toHaveLength(78)
  expect(selected).not.toContain(manifest.source)
  for (const file of original.candidate.files) {
    if (file.modelRole === 'standard-runtime') expect(selected).not.toContain(file.source)
    else if (file.name !== '__creation_candidate.json' && file.modelRole === 'author-content') expect(selected).toContain(file.source)
  }
  for (const evidence of original.candidate.evidence)
    expect(selected).toContain(original.candidate.files.find(file => file.name === evidence.file)!.source)
  expect(manifest.digest).toBe('1180c77a48101aa3244f7ddcaabbeef2be0014a8b849e158470c40d2057d10de')
})

it.each(['unverified', 'blocking'] as const)('keeps an unassigned interaction %s outside the required aggregate', verdict => {
  const interaction = assessment('interaction', verdict)
  interaction.issues.push({ severity: verdict === 'blocking' ? 'blocking' : 'advisory',
    scope: original.candidate.scopes[0]!.path, description: '未提供实际操作回执。' })
  const report = reply([assessment('content'), assessment('visual'), interaction]), before = JSON.stringify(report)
  const gate = evaluate(report)
  expect(gate).toMatchObject({ verdict: 'pass', next: 'accept', checked: ['content', 'visual'], uncovered: ['interaction'], issues: [] })
  expect(gate.assessments).toEqual([assessment('content'), assessment('visual')])
  expect(gate).not.toHaveProperty('repairTarget')
  expect(JSON.stringify(report)).toBe(before)
})

it.each(['content', 'visual'] as const)('stops when the required %s result is genuinely unverified', check => {
  const gate = evaluate(reply([assessment('content', check === 'content' ? 'unverified' : 'pass'),
    assessment('visual', check === 'visual' ? 'unverified' : 'pass')]))
  expect(gate).toMatchObject({ verdict: 'unverified', next: 'stop', uncovered: ['interaction'] })
  expect(gate.assessments.find((entry: { check: string }) => entry.check === check).verdict).toBe('unverified')
  expect(gate).not.toHaveProperty('repairTarget')
})

it('does not accept missing, repeated, contradictory or unbound required reports', () => {
  for (const report of [reply([assessment('content')]),
    reply([assessment('content'), assessment('content'), assessment('visual')]),
    reply([assessment('content'), assessment('visual')], { verdict: 'unverified' }),
    reply([assessment('content'), assessment('visual')], { candidateId: 'candidate:other' })]) {
    expect(evaluate(report)).toMatchObject({ verdict: 'unverified', next: 'stop' })
  }
  expect(evaluate(reply([assessment('content'), assessment('visual')]), original.review,
    { ...original.candidate, evidence: [] })).toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('rejects mixed scoped and legacy fields instead of silently dropping an unclassified blocker', () => {
  const blocking = { severity: 'blocking', scope: original.candidate.scopes[0]!.path,
    description: '预算反馈错误，不能交付。' }
  for (const extra of [{ issues: [blocking] }, { checked: ['content', 'visual'] }, { verdict: 'pass', issues: [] }]) {
    const gate = evaluate(reply([assessment('content'), assessment('visual')], extra))
    expect(gate).toMatchObject({ verdict: 'unverified', next: 'stop', checked: [], issues: [] })
    expect(gate.reason).toContain('不能混入旧总判断')
  }
})

it('requires actual action receipts when interaction is explicitly assigned, even if the model claims pass', () => {
  const required: CreationReviewIntent = { ...original.review, checks: ['content', 'visual', 'interaction'] }
  expect(evaluate(reply([assessment('content'), assessment('visual'), assessment('interaction')]), required))
    .toMatchObject({ verdict: 'unverified', next: 'stop' })
})

it('repairs only a required blocking scope within the original finite allowance', () => {
  const visual = assessment('visual', 'blocking'), scope = original.candidate.scopes[0]!.path
  visual.issues.push({ severity: 'blocking', scope, description: '预算状态文字与背景完全重叠，不能辨认。' })
  const report = reply([assessment('content'), visual])
  const gate = evaluate(report)
  expect(gate).toMatchObject({ verdict: 'blocking', next: 'repair', repairTarget: { paths: [scope] } })
  expect(gate.repair.criteria).toBe(original.review.criteria)
  expect(evaluate(report, original.review, original.candidate, 1)).toMatchObject({ verdict: 'blocking', next: 'stop' })
  expect(resultData(evaluateCreationReview({ candidate: original.candidate, review: original.review, reply: report,
    attempt: 1, previous: gate as any }))).toMatchObject({ next: 'stop' })
})
