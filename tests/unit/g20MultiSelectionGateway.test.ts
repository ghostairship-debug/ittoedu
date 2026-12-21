// @vitest-environment node
import { expect, it } from 'vitest'
import { namedSelectionFiles, sceneTarget } from '../helpers/g20NamedSelectionFixture'
import { programSession } from '../helpers/glxProgramSession'
import { captureSelection, selectionReference } from '../../src/renderer/workbench/SelectionContextController'
import { glxPageSelections } from '../../src/shared/workbench/executionDesktop'
import { programSelectionContext } from '../../src/main/workbench/execution/programSelectionContext'

it('keeps two selected originals independently editable and reversible in an authorized GLX run', async () => {
  const h = await programSession(namedSelectionFiles()), before = h.snapshot()
  const capture = captureSelection(h.owner.read(), [sceneTarget('first', 'a'), sceneTarget('common', 'a')], '两处选区')
  const reference = selectionReference(capture, true)
  expect(reference.writable).toEqual([{ kind: 'document' }])
  expect(selectionReference(capture, true, true).writable).toEqual(capture.targets)
  const [focus] = glxPageSelections(reference)
  const context = programSelectionContext(before, h.session.revision, focus)
  expect(context.selection).toEqual(['first', 'common'])
  const updates = [['命名态 A 正文', '多选甲已修改'], ['共用说明', '多选乙已修改']]
  const paths = context.selection.map(id => context.blocks.find(b => b.id === id)!.path)
  const originals = await Promise.all(paths.map(path => h.file('read', { path })))
  for (const [i, path] of paths.entries()) {
    const [oldText, newText] = updates[i]
    await h.file('patch', { path, expectedVersion: originals[i].version, oldText, newText })
  }
  const after = h.snapshot()
  expect(after.files['first.html']).toBe('<p>多选甲已修改</p>')
  expect(after.files['common.html']).toBe('<p>多选乙已修改</p>')
  expect(after.files['second.html']).toEqual(before.files['second.html'])
  expect(after.canvas).toEqual(before.canvas)
  expect(h.owner.read().undoDepth).toBe(2)
  expect((await h.save()).files).toEqual(after.files)
  const reverted = await h.history('undo')
  expect(reverted.files['common.html']).toBe(before.files['common.html'])
  expect(reverted.files['first.html']).toBe(after.files['first.html'])
  expect((await h.history('undo')).files).toEqual(before.files)
  expect(h.owner.read().undoDepth).toBe(0)
})
