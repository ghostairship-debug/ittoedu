// @vitest-environment node
import { expect, it } from 'vitest'
import { ElementChangeTracker } from '../../src/main/workbench/execution/ElementChangeTracker'
import { block, programSession } from '../helpers/glxProgramSession'

it.each(['page', 'block'] as const)('reverts only the named-state %s source, preserving other states and later human edits', async kind => {
  const original = '<p>原文</p>'
  const h = await programSession({ 'index.html': original, 'answer.html': original, 'other.html': original })
  expect(await h.project([
    { op: 'block.place', block: block('chosen', 'answer.html') },
    { op: 'block.place', block: block('other', 'other.html') },
    { op: 'state.add', state: { id: 'detail', name: '当前状态', pageId: 'start', visibleBlockIds: ['chosen'], initial: true } },
    { op: 'state.add', state: { id: 'other', name: '其他状态', pageId: 'start', visibleBlockIds: ['other'] } },
  ])).toMatchObject({ kind: 'read' })
  const scope = { surfaceId: 'start', stateId: 'detail' }
  const target = kind === 'page' ? { kind: 'course-surface' as const, ...scope }
    : { kind: 'course-instance' as const, ...scope, instanceId: 'chosen' }
  const path = kind === 'page' ? 'index.html' : 'answer.html'
  const tracker = new ElementChangeTracker('conversation', h.documentId, target, h.owner, h.owner.read())
  tracker.bindRun(h.runId)
  try {
    await h.file('patch', { path, oldText: '原文', newText: 'AI 改文' })
    tracker.finish()
    expect(tracker.view('submission')).toMatchObject({ target, state: 'applied', fields: ['原件源码'] })
    await h.author('other.html', '原文', '人工另改')
    const edited = h.snapshot()
    expect(await tracker.revert('submission', 'undo')).toMatchObject({ status: 'applied', change: { state: 'undone' } })
    expect(h.snapshot().files).toMatchObject({
      'index.html': original, 'answer.html': original, 'other.html': '<p>人工另改</p>',
    })
    expect(h.snapshot().canvas).toEqual(edited.canvas)
    expect(await tracker.revert('submission', 'redo')).toMatchObject({ status: 'applied', change: { state: 'applied' } })
    expect(h.snapshot()).toEqual(edited)
    expect(await h.project([{ op: 'state.remove', stateId: 'detail' }])).toMatchObject({ kind: 'read' })
    expect(await tracker.revert('submission', 'undo')).toMatchObject({ status: 'unavailable' })
    expect(h.snapshot().files[path]).toBe('<p>AI 改文</p>')
  } finally { tracker.dispose() }
})
