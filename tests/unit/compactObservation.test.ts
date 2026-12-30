// @vitest-environment node
import { expect, it } from 'vitest'
import { agentFileReceipt, projectObservationResult } from '../../src/core/tools/modelToolResult'
import { executeViewCheck } from '../../src/core/tools/ViewActionTools'
import { contextReadSchema, readContextMessage } from '../../src/main/workbench/execution/ContextReadTool'

const read = { tool: 'file.read', input: { source: 'history', sourceId: 'run:current:tool:preview' } }
const operation = { tool: 'file.read', input: { source: 'operation', ticket: 'call-123' } }
const actionReceipt = { application: 'applied', observation: 'complete', dispatch: 'dispatched', goal: 'unverified',
  trustedInputDispatched: true, hitPoint: { x: 30, y: 45 }, targetRect: { x: 0, y: 10, width: 54, height: 60 } }
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
function frame(generation: number) {
  const elements = Array.from({ length: 140 }, (_, index) => ({
    handle: 'item-' + index, label: '选项 ' + index, role: 'button', tag: 'button', text: '选项 ' + index, editable: false,
    rect: { x: 0, y: index * 20, width: 60, height: 20 },
  }))
  const data = { source: 'live-html-preview', generation, identity: { documentId: 'work', epoch: 'e', revision: 5,
    leaseId: 'lease', loadId: 'render', runId: 'current', bindingVersion: 2, url: 'file:///work.html' },
    viewport: { width: 800, height: 640 }, structure: ['初始内容'], elements, errors: [] as string[] }
  return { kind: 'read' as const, data: { ...data, elementsPage: { offset: 0, total: 140, query: '' }, fullObservation: data } }
}

it('sends changed controls, new and removed text, and a direct path to the full captured list', () => {
  const previous = frame(1), current = frame(2)
  const last = current.data.elements.at(-1)!
  last.label = '保存成功'
  last.handle = 'new'
  current.data.structure[0] = '已保存'
  const result = { ...current, data: { ...current.data, actionReceipt } }
  const original = structuredClone(result)
  expect(bytes(projectObservationResult('view.observe', previous, { read }))).toBeLessThanOrEqual(6144)
  const sent = projectObservationResult('view.check', result, { read, previous })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { actionReceipt, elements: [{ handle: 'new', label: '保存成功' }],
    structure: ['已保存'], window: { since: 1, changed: 1, removedText: ['初始内容'], invalidated: ['item-139'] },
    fullObservationSource: { sourceId: read.input.sourceId, notice: expect.stringContaining('file.read') } } })
  expect(result).toEqual(original)
  const { fullObservationSource } = JSON.parse(JSON.stringify(sent)).data
  expect(fullObservationSource.notice).toContain('source=history')
  expect(fullObservationSource.notice).toContain('#/data/fullObservation/elements')
  expect(JSON.stringify(sent).split(read.input.sourceId)).toHaveLength(2)
  const sourceId = fullObservationSource.sourceId + '#/data/fullObservation/elements'
  let body = ''
  do {
    const page = readContextMessage({ role: 'tool', content: JSON.stringify(result) },
      contextReadSchema.parse({ sourceId, offset: body.length, maxChars: 3000 }))
    body += page.data.text
    if (!page.data.truncated) break
    expect(page.data.nextOffset).toBe(body.length)
  } while (true)
  expect(JSON.parse(body)).toEqual(current.data.elements)
})

it('does not carry a baseline into a new load or an explicit query, or compact requested full detail', () => {
  const previous = frame(2), current = frame(3)
  const result = { ...current, data: { ...current.data, actionReceipt } }
  for (const change of [{ identity: { ...current.data.identity, loadId: 'new-load' } },
    { viewport: { width: 500, height: 800 } }, { elementsPage: { query: '选项', offset: 0 } }]) {
    const value = projectObservationResult('view.check', { ...result, data: { ...result.data, ...change } }, { previous, read: operation })
    expect(value).toMatchObject({ data: { fullObservationSource: { read: operation }, elements: expect.arrayContaining([expect.objectContaining({ handle: 'item-0' })]) } })
    expect(value).not.toHaveProperty('data.window.since')
  }
  expect(projectObservationResult('view.observe', current, { read, detail: 'high' })).toBeUndefined()
  expect(projectObservationResult('file.read', current, { read })).toBeUndefined()
  expect(projectObservationResult('view.observe', current, {})).toBeUndefined()
})

it('shows unchanged visible work after a reload even when the preview identity survives', () => {
  const previous = frame(4), current = frame(5)
  const result = { ...current, data: { ...current.data, actionReceipt } }
  const sent = projectObservationResult('view.check', result, { previous, read, reload: true })
  expect(bytes(sent)).toBeLessThanOrEqual(6144)
  expect(sent).toMatchObject({ data: { actionReceipt, structure: ['初始内容'] } })
  expect(sent).not.toHaveProperty('data.window.since')
})

it('retains the final hit, a prior issue and an exact failure while omitting successful intermediate frames', () => {
  const first = frame(2), last = frame(4)
  first.data.errors.push('控件被遮挡')
  const steps = [first, frame(3), last].map((result, index) => ({ index, tool: 'view.click', result }))
  const check = { status: 'failed', observationStep: 2, initial: frame(1), steps: [...steps,
    { index: 3, tool: 'view.input', result: { kind: 'error', code: 'blocked', message: '无法输入', data: {
      actionReceipt: { ...actionReceipt, application: 'not_applied', trustedInputDispatched: false } } } }] }
  const sent = projectObservationResult('view.check', { ...last, data: { ...last.data, check } }, { read })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { check: { status: 'failed', observationStep: 2, stepCount: 4,
    steps: [{ index: 0, errors: ['控件被遮挡'] }, { index: 3, code: 'blocked', actionReceipt: {
      application: 'not_applied', trustedInputDispatched: false, hitPoint: actionReceipt.hitPoint } }] } } })
  expect(JSON.stringify(sent)).not.toContain('"fullObservation":')
  expect(check.steps[0]!.result).toBe(first)
})

it.each(['text-not-observed', 'already-matched', 'label-not-observed'])(
  'distinguishes applied input from matched assertions in an oversized batch ending in %s', reason => {
    const steps = [frame(2), frame(3), frame(4)].map(({ data }, index) => ({
      index, tool: 'view.click', result: { kind: 'read', data: { ...data, actionReceipt } },
      expectation: [undefined, { status: 'matched' }, { status: 'unverified', reason }][index],
      ...(index === 2 && reason === 'already-matched' && { changes: { appeared: ['当前选择'], disappeared: ['备选项'] } }),
    }))
    const check = { status: 'unverified', initial: frame(1), observationStep: 2, steps }
    const data = { ...steps[2]!.result.data, check, observationIssues: [{ kind: 'clipped-control', target: 'x'.repeat(5000) }] }
    const sent = projectObservationResult('view.check', { kind: 'read', data }, { read })
    expect(bytes(sent)).toBeLessThanOrEqual(3072)
    expect(sent).toMatchObject({ data: { partial: true, check: { status: 'unverified', stepCount: 3,
      appliedSteps: [0, 1, 2], expectedSteps: [1, 2], matchedSteps: [1],
      steps: [{ index: 2, expectation: { status: 'unverified', reason } }] } } })
    if (reason === 'already-matched') expect(sent).toHaveProperty('data.check.steps.0.changes', steps[2]!.changes)
    if (reason === 'label-not-observed') expect(sent).toHaveProperty('data.availableTargets.0.label')
    else expect(sent).not.toHaveProperty('data.availableTargets')
    expect(check.steps).toHaveLength(3)
  })

it('keeps scroll names separate from visible readings and includes the current choices without a screenshot', () => {
  const previous = frame(1), current = frame(2)
  const scrollTargets = [{ role: 'radio', label: '同意', within: '第二句' }]
  const pick = { ...current.data.elements[0]!, label: '改选', interactive: true }
  const fullObservation = { ...current.data.fullObservation, elements: [pick], scrollTargets }
  const data = { ...current.data, fullObservation, detail: 'state', actionReceipt,
    check: { status: 'unverified', initial: previous, observationStep: 0,
      steps: [{ index: 0, tool: 'view.click', result: current }] } }
  const project = (issues: unknown[]) => projectObservationResult('view.check',
    { kind: 'read', data: { ...data, observationIssues: issues } }, { read, previous })
  for (const sent of [project([]), project([{ kind: 'clipped-control', target: 'x'.repeat(5000) }])]) {
    expect(bytes(sent)).toBeLessThanOrEqual(3072)
    expect(sent).toHaveProperty('data.scrollTargets', scrollTargets)
    expect(sent).toHaveProperty('data.check.status', 'unverified')
    expect(JSON.stringify(sent).split('第二句')).toHaveLength(2)
    expect(JSON.stringify(sent)).toContain('改选')
  }
})

it('fills the offscreen answer field even when a visible heading has the same name', async () => {
  const { identity } = frame(1).data
  const heading = { handle: 'title', role: 'heading', label: '我的答案', tag: 'h3', editable: false, interactive: false }
  const field = { ...heading, handle: 'answer', role: 'textbox', tag: 'input', editable: true, interactive: true, value: '' }
  const view = { source: 'isolated-html-preview', identity, generation: 1, elements: [heading] }
  const inputs: string[] = []
  const checked = await executeViewCheck({ detail: 'state', steps: [
    { action: 'input', target: { label: '我的答案' }, value: '乙' },
  ] }, async () => ({ kind: 'read', data: view }), async (_, __, input) => {
    inputs.push(input.handle)
    return { kind: 'read', data: { ...view, generation: 3, elements: [{ ...field, value: input.value }],
      actionReceipt: { ...actionReceipt, goal: 'achieved' } } }
  }, () => null, undefined, undefined, undefined,
  async () => ({ kind: 'read', data: { ...view, generation: 2, elements: [field] } }))
  expect(inputs).toEqual(['answer'])
  expect(checked).toMatchObject({ data: { check: { status: 'passed', steps: [
    { changes: { appeared: ['乙'], disappeared: [] } },
  ] } } })
})

it('keeps a blocked attempt on the revealed screen separate from the prior step and its issues', async () => {
  const { identity } = frame(1).data
  const button = (label: string) => ({ label, handle: label, role: 'button', tag: 'button', editable: false })
  const view = { source: 'isolated-html-preview', identity, elements: [button('开始')] }
  const upper = [{ kind: 'clipped-text', target: '上屏说明' }]
  const lower = [{ kind: 'control-center-covered', target: '提交', blockedBy: '页脚' }]
  const blocked = { dispatch: 'dispatched', application: 'not_applied', trustedInputDispatched: false,
    observation: 'not_requested', goal: 'unverified', reason: 'covered-element' }
  const result = await executeViewCheck({ detail: 'state', steps: [
    { action: 'click', target: { label: '开始' } }, { action: 'click', target: { label: '提交' } },
  ] }, async () => ({ kind: 'read', data: { ...view, generation: 1 } }), async index => index === 0
    ? { kind: 'read', data: { ...view, generation: 2, actionReceipt, observationIssues: upper } }
    : { kind: 'error', code: 'blocked', message: '提交被遮挡', data: { actionReceipt: blocked } },
  () => null, undefined, undefined, undefined,
  async () => ({ kind: 'read', data: { ...view, generation: 3, elements: [button('提交')], observationIssues: lower } }))
  const sent = projectObservationResult('view.check', result, { read })
  expect(sent).toMatchObject({ data: { generation: 3, observationIssues: lower, actionReceipt: blocked,
    check: { appliedSteps: [0], steps: [{ index: 0, observationIssues: upper }, { index: 1, code: 'blocked' }] } } })
  expect(result).not.toHaveProperty('data.check.observationStep')
})

it('keeps feedback for a first-step handle on a crowded page without treating the click as a pass', async () => {
  const previous = frame(1), after = frame(2)
  const feedback = '再查一查原文第二段'
  after.data.elements.push({ ...after.data.elements[0]!, handle: 'feedback', tag: 'output', role: 'status', text: feedback, label: feedback })
  const result = await executeViewCheck({ detail: 'state', steps: [
    { action: 'click', target: { handle: 'item-32' } },
  ] }, async () => { throw new Error('must reuse the live handle') }, async () => ({
    kind: 'read', data: { ...after.data, detail: 'state', actionReceipt,
      observationIssues: Array.from({ length: 8 }, (_, i) => ({ kind: 'clipped-control', target: '详细控件名'.repeat(20) + i })) },
  }), () => null, () => previous.data.elements)
  const sent = projectObservationResult('view.check', result, { previous, read })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { check: { status: 'unverified', appliedSteps: [0], matchedSteps: [],
    steps: [{ changes: { appeared: [feedback], disappeared: [] } }] } } })
})

it('marks a complete change of handles without filling the result with obsolete examples', () => {
  const previous = frame(1), current = frame(2)
  for (const control of current.data.elements) control.handle += '-new'
  const sent = projectObservationResult('view.check', { ...current, data: { ...current.data, actionReceipt } }, { previous, read })
  expect(sent).toMatchObject({ data: { window: { since: 1, removed: 140, invalidatedAll: true } } })
  expect(sent).not.toHaveProperty('data.window.invalidated')
})

it('keeps unknown outcomes and their read source when diagnostics alone exceed the budget', () => {
  const current = frame(2)
  const result = { ...current, data: { ...current.data, errors: ['完整日志'.repeat(4000)],
    actionReceipt: { ...actionReceipt, application: 'unknown', observation: 'failed' } } }
  const sent = projectObservationResult('view.check', result, { read: operation })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { actionReceipt: { application: 'unknown', observation: 'failed' },
    identity: current.data.identity, fullObservationSource: { read: operation }, partial: true } })
})

it('compares complete pages when a button outside the first page changes', () => {
  const previous = frame(1), after = frame(2)
  after.data.elements.at(-1)!.label = '最后一项已完成'
  const result = { ...after, data: { ...after.data, elements: after.data.elements.slice(0, 120),
    actionReceipt, check: { status: 'unverified', steps: [{ index: 0, tool: 'view.click', result: after }] } } }
  expect(projectObservationResult('view.check', result, { read, previous })).toMatchObject({
    data: { elements: [{ handle: 'item-139', label: '最后一项已完成' }], window: { total: 140, changed: 1, removed: 0 } },
  })
})

it('keeps distinct controls in reading order after a dense grid, including unseen choices after a one-row query', () => {
  const { data } = frame(1)
  const cells = data.elements.slice(0, 117).map((item, i) => ({ ...item, role: 'gridcell', label: '格子 ' + i, text: '',
    rect: { x: i % 13 * 24, y: Math.floor(i / 13) * 24, width: 24, height: 24 } }))
  const elements = [...cells,
    { ...cells[0]!, handle: 'next', role: 'button', text: '下一步', label: '下一步' },
    { ...cells[0]!, handle: 'icon', role: 'button', label: '撤销' },
    { ...cells[0]!, handle: 'name', role: 'textbox', tag: 'input', label: '名称', editable: true, value: '作者手改' }]
  const snapshot = { ...data.fullObservation, elements }
  const initial = { kind: 'read' as const, data: { ...snapshot, fullObservation: snapshot,
    elementsPage: { query: '', offset: 0, total: elements.length } } }
  const queried = { ...initial, data: { ...initial.data, elements: [cells[116]!],
    elementsPage: { query: '格子 116', offset: 0, total: 1 } } }
  const changed = { ...cells[116]!, handle: 'selected', label: '已选中' }
  const after = { ...snapshot, generation: 2, elements: elements.map((item, i) => i === 116 ? changed : item) }
  const action = { ...initial, data: { ...initial.data, ...after, fullObservation: after, actionReceipt } }
  const first = projectObservationResult('view.observe', initial, { read })
  const next = projectObservationResult('view.check', action, { previous: queried, read })
  expect(next).toMatchObject({ data: { window: { since: 1, changed: 1 }, actionReceipt,
    elements: expect.arrayContaining([expect.objectContaining({ handle: 'selected', label: '已选中' })]) } })
  for (const result of [first, next]) {
    expect(result).toMatchObject({ data: { fullObservationSource: { sourceId: read.input.sourceId, notice: expect.stringContaining('#/data/fullObservation/elements') } } })
    if (result?.kind !== 'read') throw new Error('Expected a projected observation')
    const { elements: rows } = result.data as { elements: { handle: string }[] }
    expect(rows.slice(-3)).toMatchObject([{ handle: 'next', label: '下一步' }, { handle: 'icon', label: '撤销' },
      { handle: 'name', editable: true, value: '作者手改' }])
    expect(rows.map(row => row.handle)).not.toContain('item-115')
  }
  const sourceId = read.input.sourceId + '#/data/fullObservation/elements/115'
  const item = readContextMessage({ role: 'tool', content: JSON.stringify(action) }, contextReadSchema.parse({ sourceId }))
  expect(JSON.parse(item.data.text)).toEqual(cells[115])
})

it('suppresses only a known creation echo, leaving edits and cursors intact', () => {
  const input = { mode: 'create', content: '原始草稿' }
  const metadata = { writableTarget: 'current', authoring: { rawLength: 4 }, nextCursor: 'c' }
  for (const field of ['text', 'markdown']) {
    const create = (content: string, truncated: boolean) => ({ kind: 'read' as const,
      data: { version: '1', target: 'doc', [field]: { ...metadata, content, truncated } } })
    for (const [content, truncated] of [['原始草稿', false], ['原始', true]] as const) {
      const result = create(content, truncated)
      expect(agentFileReceipt('file.write', result, input)).toEqual({ kind: 'read', data: { version: '1', target: 'doc',
        [field]: { ...metadata, truncated, inputPrefixChars: content.length } } })
      expect(agentFileReceipt('file.read', result, input)).toBe(result)
      expect(agentFileReceipt('file.write', result, { ...input, mode: 'replace' })).toBe(result)
      expect(result.data[field]).toHaveProperty('content', content)
    }
    for (const edited of [create('原始', false), create('手改', true), create('原始手改', false)])
      expect(agentFileReceipt('file.write', edited, input)).toBe(edited)
  }
})

it('names each successful file path once without changing the original operation, version or warnings', () => {
  const path = '/draft/lesson.html', status = 'success', operationId = 'write'
  const entry = { entryId: 'lesson', status, targetPath: path, affectedPaths: [path] }
  const operation = { operationId, status, items: [entry], affectedPaths: [path] }
  const facts = { path, saved: true, afterVersion: 'v2', missing: ['image.png'], pageInspection: { warnings: ['missing'] } }
  const result = { kind: 'read' as const, data: { ...facts, operation } }
  const original = structuredClone(result)
  expect(agentFileReceipt('file.write', result)).toEqual({ kind: 'read', data: { ...facts,
    operation: { operationId, status, items: [{ entryId: 'lesson', status }] } } })
  expect(result).toEqual(original)
})

it('keeps copy provenance and does not collapse partial, multi-item or additional file effects', () => {
  const sourcePath = '/source', targetPath = '/copy', affectedPaths = [sourcePath, targetPath]
  const item = { status: 'success', sourcePath, targetPath, sourceEntryId: 'source', entryId: 'copy' }
  const entry = { ...item, copied: 'current-draft', affectedPaths }
  const operation = { operationId: 'copy', status: 'success', items: [entry], affectedPaths }
  const result = { kind: 'read' as const, data: { operation, copied: entry.copied } }
  const original = structuredClone(result)
  expect(agentFileReceipt('file.copy', result)).toEqual({ kind: 'read', data: { copied: 'current-draft',
    operation: { operationId: 'copy', status: 'success', items: [item] } } })
  expect(result).toEqual(original)
  expect(agentFileReceipt('file.move', result)).toBe(result)
  for (const change of [{ status: 'partial' }, { items: [{ ...entry, status: 'failed', error: { message: 'missing' } }] },
    { items: [entry, entry] }, { affectedPaths: [...affectedPaths, '/assets'] },
    { items: [{ ...entry, affectedPaths: [...affectedPaths, '/assets'] }] }]) {
    const other = { ...result, data: { ...result.data, operation: { ...operation, ...change } } }
    expect(agentFileReceipt('file.copy', other)).toBe(other)
  }
})

it('keeps the failed step and last observed step when a second click returns an oversized error', async () => {
  const first = frame(2)
  first.data.elements[0]!.label = '继续'
  const blocked = { operationId: 'second-click', dispatch: 'dispatched', application: 'not_applied',
    observation: 'not_requested', goal: 'unverified', reason: 'covered-element' }
  const message = '点击被遮挡'.repeat(5000)
  const result = await executeViewCheck({ detail: 'state', steps: [
    { action: 'click', target: { label: '选项 0' }, expect: { label: '继续' } },
    { action: 'click', target: { label: '继续' } },
  ] }, async () => frame(1), async index => index === 0
    ? { ...first, data: { ...first.data, actionReceipt } }
    : { kind: 'error', code: 'preview-action-failed', message, data: { actionReceipt: blocked } }, () => null)
  const sent = projectObservationResult('view.check', result, { read, detail: 'state' })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { actionReceipt: blocked, fullObservationSource: { sourceId: read.input.sourceId },
    check: { status: 'failed', observationStep: 0, stepCount: 2, appliedSteps: [0], matchedSteps: [0],
      steps: expect.arrayContaining([expect.objectContaining({ index: 1, tool: 'view.click', code: 'preview-action-failed' })]) } } })
  expect(result).toHaveProperty('data.check.steps.1.result.message', message)
})

it('keeps geometry, current handles and distinct URLs while folding a repeated frame address and label', () => {
  const { data } = frame(1)
  const currentUrl = data.identity.url
  const observe = (url: string) => projectObservationResult('view.observe', { kind: 'read', data: {
    ...data, currentUrl, elements: [data.elements[0], { ...data.elements[1], text: 'visible text' }],
    observationScope: { frames: [{ frameId: 1, status: 'observed', url }] },
  } }, { read })
  const sent = observe(currentUrl)
  expect(JSON.stringify(sent).split(currentUrl)).toHaveLength(2)
  expect(sent).toMatchObject({ data: { identity: data.identity, generation: 1, elements: [
    { handle: 'item-0', label: '选项 0', rect: data.elements[0]!.rect },
    { handle: 'item-1', label: '选项 1', text: 'visible text' },
  ] } })
  expect(sent).not.toHaveProperty('data.elements.0.text')
  expect(observe('other')).toHaveProperty('data.observationScope.frames.0.url', 'other')
  expect(data.elements[0]!.text).toBe('选项 0')
})

it('keeps the current step change, failed expectation, runtime error and image in an oversized check', () => {
  const previous = frame(1), current = frame(2)
  const appeared = ['本组记录', '打印', '关闭', '核对了 1 次', '第 3 格最先对不上']
  current.data.structure.splice(0, 1, ...appeared)
  const errors = [{ level: 'error', message: 'Uncaught ReferenceError' }]
  const image = { resourceId: 'capture', mimeType: 'image/png' }
  const observationIssues = Array.from({ length: 100 }, (_, i) => ({ kind: 'clipped-control', target: '控件' + i }))
  const target = { label: '确认' }
  const expectation = { status: 'mismatch', actual: '未完成' }
  const check = { status: 'failed', initial: previous, observationStep: 0,
    steps: [{ index: 0, tool: 'view.click', target, expectation, result: current }] }
  const result = { kind: 'read' as const, data: { ...current.data, check, errors, diagnostics: [], image, actionReceipt, observationIssues } }
  const sent = projectObservationResult('view.check', result, { read, previous })
  expect(bytes(sent)).toBeLessThanOrEqual(3072)
  expect(sent).toMatchObject({ data: { partial: true, image, errors, diagnostics: [], actionReceipt, generation: 2, observationIssuesTotal: 100,
    identity: { documentId: 'work', epoch: 'e', revision: 5, loadId: 'render' },
    check: { status: 'failed', observationStep: 0, steps: [{ index: 0, target, expectation,
      changes: { appeared, disappeared: ['初始内容'] } }] } } })
  expect(result.data.observationIssues).toHaveLength(100)
})
