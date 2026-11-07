import { expect, it, vi } from 'vitest'
import { insertComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'
import type { ComponentLibraryEntry } from '../../src/shared/contracts/component-platform/library'
import type { CourseProjectV10 } from '../../src/shared/contracts/component-platform/project'

const destination = (): CourseProjectV10 => ({ schemaVersion: 11, id: 'destination', revision: 0, title: '', rootIds: ['page'],
  definitions: { page: { id: 'page', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.flow' } } },
  instances: { page: { id: 'page', definitionId: 'page', data: {}, childIds: ['inner'], container: { kind: 'flow' } },
    inner: { id: 'inner', definitionId: 'page', data: {}, childIds: [], container: { kind: 'slide' } } },
  assets: {}, global: { underlay: [], overlay: [] } })
const asset = (): ComponentLibraryEntry => ({ schemaVersion: 2, id: 'asset', title: '',
  definitions: { feedback: { id: 'feedback', role: 'behavior', implementation: { kind: 'builtin', key: 'guoling.feedback' } },
    custom: { id: 'custom', role: 'content', implementation: { kind: 'source', language: 'javascript', source: 'export default {}' } } },
  example: { rootIds: ['feedback', 'sibling', 'inner'], instances: {
    feedback: { id: 'feedback', definitionId: 'feedback', data: { stateKey: 'answer', target: { kind: 'instance', instanceId: 'inner' }, correct: '' } },
    sibling: { id: 'sibling', definitionId: 'feedback', data: { stateKey: 'answer', target: { kind: 'instance', instanceId: 'inner' } } },
    inner: { id: 'inner', definitionId: 'custom', data: {} },
  } }, inputs: [{ instanceId: 'feedback', path: ['target'], role: 'target' }, { instanceId: 'feedback', path: ['correct'], role: 'prose' },
    { instanceId: 'inner', path: [], role: 'custom' }], assets: {}, resources: { assets: {}, components: {} } })
const options = { container: { kind: 'instance' as const, instanceId: 'page' }, index: 0 }

it('resolves only a declared native reference handle and keeps its destination separate from same-name source IDs and prose', () => {
  const resolveInputReference = vi.fn(() => 'inner'), project = destination(), original = asset()
  const insertion = prepareComponentLibraryInsertion(project, original, { ...options, resolveInputReference,
    inputs: { target: { kind: 'instance', instanceId: 'tObserved' }, prose: 'tObserved', custom: { stateKey: 'tObserved', target: { kind: 'instance', instanceId: 'tObserved' } } } })
  const after = applyComponentOperation(project, insertion.command)
  expect(resolveInputReference.mock.calls).toEqual([[{ kind: 'instance', id: 'tObserved', role: 'target' }]])
  expect(after.instances[insertion.identities.instances.get('feedback')!].data).toMatchObject({ target: { instanceId: 'inner' }, correct: 'tObserved' })
  expect(after.instances[insertion.identities.instances.get('sibling')!].data).toMatchObject({ target: { instanceId: insertion.identities.instances.get('inner') } })
  expect(after.instances[insertion.identities.instances.get('inner')!].data).toEqual({ stateKey: 'tObserved', target: { kind: 'instance', instanceId: 'tObserved' } })
  expect(original.example.instances.feedback.data).toMatchObject({ target: { instanceId: 'inner' }, correct: '' })
})

it.each(['missing', 'denied'] as const)('does not dispatch a library insertion when its resolved reference is %s', async failure => {
  const project = destination(), dispatch = vi.fn(), before = structuredClone(project)
  const resolveInputReference = vi.fn(() => { if (failure === 'denied') throw new Error('目标不在当前观察授权内'); return 'missing' })
  await expect(insertComponentLibraryEntry(project, asset(), { ...options, resolveInputReference,
    inputs: { target: { kind: 'instance', instanceId: 'tObserved' } } }, dispatch)).rejects.toThrow(failure === 'denied' ? '观察授权' : '对象不存在')
  expect(dispatch).not.toHaveBeenCalled()
  expect(project).toEqual(before)
})
