import { expect, it } from 'vitest'
import { CHOICE_DEFINITION, choiceRuntimeImplementation } from '../../src/components/choice'
import { FEEDBACK_DEFINITION, VISIBILITY_DEFINITION, feedbackRuntimeImplementation, visibilityRuntimeImplementation } from '../../src/components/input/behaviors'
import { extractComponentLibraryEntry, prepareComponentLibraryInsertion } from '../../src/core/components/library'
import { applyComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { ComponentRuntimeWorld } from '../../src/player/components/ComponentRuntimeWorld'
import type { ComponentRuntimeImplementation, CourseProjectV10 } from '../../src/shared/contracts/component-platform'

function sourceProject(): CourseProjectV10 {
  return { schemaVersion: 11, id: 'state-consumers', revision: 0, title: '', rootIds: ['page'], entry: { rootInstanceId: 'page' },
    definitions: { [CHOICE_DEFINITION.id]: structuredClone(CHOICE_DEFINITION), [FEEDBACK_DEFINITION.id]: structuredClone(FEEDBACK_DEFINITION),
      [VISIBILITY_DEFINITION.id]: structuredClone(VISIBILITY_DEFINITION),
      page: { id: 'page', role: 'content', implementation: { kind: 'builtin', key: 'guoling.container.flow' } },
      details: { id: 'details', role: 'content', implementation: { kind: 'builtin', key: 'test.details' } } },
    instances: {
      page: { id: 'page', definitionId: 'page', data: {}, childIds: ['question', 'feedback', 'details', 'visibility'], container: { kind: 'flow' } },
      question: { id: 'question', definitionId: CHOICE_DEFINITION.id, data: { label: 'Choose', options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
        correctOptionIds: ['yes'], stateKey: 'shared-answer' } },
      feedback: { id: 'feedback', definitionId: FEEDBACK_DEFINITION.id, data: { stateKey: 'shared-answer', target: { kind: 'instance', instanceId: 'question' },
        pending: 'Waiting', correct: 'Correct', incorrect: 'Try again' } },
      details: { id: 'details', definitionId: 'details', data: {} },
      visibility: { id: 'visibility', definitionId: VISIBILITY_DEFINITION.id, data: { stateKey: 'shared-answer', target: { kind: 'instance', instanceId: 'details' }, field: 'correct', equals: true } },
    }, assets: {}, global: { underlay: [], overlay: [] } }
}

it.each([false, true])('runs copied legacy choice, feedback and visibility on actual runtime state with explicit sharing=%s', async shared => {
  const source = sourceProject(), resources = { assets: {}, components: {} }, sourceIds = source.instances.page.childIds!
  const entry = extractComponentLibraryEntry(source, resources, { id: 'answer-group', title: '', rootIds: sourceIds }).entry
  const insertion = prepareComponentLibraryInsertion(source, entry, { container: { kind: 'instance', instanceId: 'page' }, index: sourceIds.length,
    ...(shared ? { stateBindings: { 'shared-answer': 'shared-answer' } } : {}) })
  const project = applyComponentOperation(source, insertion.command), copyId = (id: string) => insertion.identities.instances.get(id)!
  const before = structuredClone(project), nodes = new Map<string, HTMLElement>(), host = document.createElement('div'), diagnostics: string[] = []
  document.body.append(host)
  const implementations = new Map<string, ComponentRuntimeImplementation>([
    ['guoling.choice', choiceRuntimeImplementation], ['guoling.feedback', feedbackRuntimeImplementation], ['guoling.visibility', visibilityRuntimeImplementation],
    ['test.details', { mount: ({ root }) => { if (root) root.textContent = 'Explanation'; return { update() {}, dispose() {} } } }],
  ])
  const world = new ComponentRuntimeWorld(`library-state-${shared}`, { mode: 'play', authoring: false, progressPersistence: false,
    builtins: implementations, report: message => { diagnostics.push(message) } })
  for (const instance of Object.values(project.instances)) {
    const node = document.createElement('div'); node.dataset.instanceId = instance.id; host.append(node); nodes.set(instance.id, node)
    world.bind(instance.id, node); world.bindTarget(instance.id, node)
  }
  const feedback = (id: string) => nodes.get(id)!.querySelector('output')?.textContent
  const answer = (id: string, value: string) => {
    const control = nodes.get(id)!.querySelector<HTMLInputElement>(`input[value="${value}"]`)
    expect(control).not.toBeNull(); control!.click()
  }
  try {
    await world.sync(project, resources)
    expect(diagnostics).toEqual([])
    expect(feedback('question')).toBe('Waiting'); expect(feedback(copyId('question'))).toBe('Waiting')
    expect(nodes.get('details')!.hidden).toBe(true); expect(nodes.get(copyId('details'))!.hidden).toBe(true)

    answer(copyId('question'), 'yes')
    expect(feedback(copyId('question'))).toBe('Correct')
    expect(nodes.get(copyId('details'))!.hidden).toBe(false)
    const copyStateKey = (project.instances[copyId('question')].data as { stateKey: string }).stateKey
    expect(world.getState(copyStateKey)).toMatchObject({ instanceId: copyId('question'), value: ['yes'], correct: true, submitted: true })
    expect(nodes.get('question')!.querySelector<HTMLInputElement>('input[value="yes"]')!.checked).toBe(false)
    if (shared) {
      expect(copyStateKey).toBe('shared-answer')
      expect(feedback('question')).toBe('Correct')
      expect(nodes.get('details')!.hidden).toBe(false)
    } else {
      expect(copyStateKey).not.toBe('shared-answer')
      expect(world.getState('shared-answer')).toBeUndefined()
      expect(feedback('question')).toBe('Waiting')
      expect(nodes.get('details')!.hidden).toBe(true)
      answer('question', 'no')
      expect(feedback('question')).toBe('Try again')
      expect(nodes.get('details')!.hidden).toBe(true)
      expect(feedback(copyId('question'))).toBe('Correct')
      expect(nodes.get(copyId('details'))!.hidden).toBe(false)
    }
    expect(project).toEqual(before)
    expect(diagnostics).toEqual([])
  } finally { await world.dispose(); host.remove() }
})
