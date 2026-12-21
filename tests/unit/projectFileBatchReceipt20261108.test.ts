// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { modelToolResult, reconciledToolResult, serviceToolOutcome } from '../../src/core/tools/modelToolResult'
import { projectFileRegistration } from '../../src/core/tools/ProjectFileTools'
import type { ToolResult } from '../../src/shared/workbench/tools'

function data(result: ToolResult): Record<string, any> {
  if (result.kind !== 'read') throw new Error('Expected batch receipt')
  return result.data as Record<string, any>
}

it('commits a GLX edit batch atomically and reissues its receipt without a duplicate transaction', async () => {
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '旧页' })))
  const invoke = (input: object) => projectFileRegistration('project.edit').handler({ projectEdit: session }, input)
  const edit = { operationId: 'page-edit', expectedRevision: 0, operations: [
    { op: 'page.update', pageId: 'start', patch: { title: '新页' } },
    { op: 'state.add', state: { pageId: 'start', id: 'visible', name: '显示' } },
  ] }
  const initial = session.snapshot()
  await expect(invoke({ ...edit, operations: [...edit.operations, { op: 'block.remove', blockId: 'missing' }] })).rejects.toThrow('not-found')
  expect(session.snapshot()).toEqual(initial)
  expect(session.undoDepth).toBe(0)
  const result = await invoke(edit)
  expect(data(result)).toMatchObject({ beforeRevision: 0, revision: 1, operationId: 'page-edit' })
  expect(session.snapshot().deck.pages[0].title).toBe('新页')
  expect(session.snapshot().canvas.states[0]).toMatchObject({ id: 'visible' })
  expect(await invoke(edit)).toEqual(result)
  await expect(invoke({ ...edit, operations: edit.operations.slice(0, 1) })).rejects.toThrow('operation-payload-mismatch')
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(session.snapshot()).toEqual(initial)
})

it('settles retained unknown content operations without disclosing inputs or replaying a lost reply', () => {
  const common = { commit: 'unknown', operationId: 'lost-reply', usability: 'unverified',
    delivery: 'not_requested', diagnostics: [], insertedIds: [], input: { source: 'PRIVATE_SENTINEL' } }
  const raw: ToolResult = { kind: 'read', data: { ...common, operations: ['a.html', 'b.html'].map((path, operationIndex) =>
    ({ kind: 'read', data: { ...common, operationIndex, path } })) } }
  const before = structuredClone(raw)
  const projected = modelToolResult('project.apply', raw)
  expect(JSON.stringify(projected)).not.toContain('PRIVATE_SENTINEL')
  expect(serviceToolOutcome('project.apply', projected)).toMatchObject({ status: 'unknown' })
  const receipt: ToolResult = { kind: 'document-operation', result: { status: 'applied', documentId: 'work',
    operationId: 'lost-reply', revision: 1, beforeRevision: 0, persistence: 'recoverable' }, affected: [] }
  expect(data(reconciledToolResult('project.apply', projected, receipt))).toMatchObject({
    commit: 'committed', operations: [
      { data: { commit: 'committed', operationIndex: 0, operationId: 'lost-reply', path: 'a.html' } },
      { data: { commit: 'committed', operationIndex: 1, operationId: 'lost-reply', path: 'b.html' } },
    ],
  })
  expect(raw).toEqual(before)
})

it('keeps each retained item operationId after removing its repeated common receipt', () => {
  const receipt = { status: 'applied', operationId: 'retained', documentId: 'document', beforeRevision: 0, revision: 1, persistence: 'recoverable' }
  const raw = { kind: 'read', data: { commit: 'committed', receipt, operations: [
    { kind: 'read', data: { commit: 'committed', receipt, operationIndex: 0, path: 'a.style.json' } },
  ] } } as ToolResult
  const before = structuredClone(raw), result = data(modelToolResult('project.apply', raw))
  expect(result.operations[0].data).toMatchObject({ operationId: 'retained', operationIndex: 0, path: 'a.style.json', commit: 'committed' })
  expect(result.operations[0].data).not.toHaveProperty('receipt')
  expect(raw).toEqual(before)
})

it('requires a real GLX session, full document scope and write permission', () => {
  const registration = projectFileRegistration('project.edit')
  const scope = { kind: 'text' as const, glxV2: true, writableTargetKinds: ['document'] as const, wholeDocumentWritable: true }
  expect(registration.supports({ scopes: [scope] })).toBe(true)
  expect(registration.supports({ fileAccess: 'read', scopes: [scope] })).toBe(false)
  expect(registration.supports({ fileAccess: 'write', scopes: [] })).toBe(false)
  expect(registration.supports({ scopes: [{ ...scope, glxV2: false }] })).toBe(false)
  expect(registration.supports({ scopes: [{ ...scope, writableTargetKinds: ['course-surface'], wholeDocumentWritable: false }] })).toBe(false)
  expect(projectFileRegistration('project.apply')).toBeUndefined()
})
