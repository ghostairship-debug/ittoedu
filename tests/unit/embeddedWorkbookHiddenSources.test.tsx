// @vitest-environment node
import { expect, it } from 'vitest'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { inspectOfficeFields } from '../../src/main/workbench/office/workspaceFields'
import { glxOfficeSession, roster } from '../helpers/glxOfficeSession'
import type { ProjectData } from '../../src/core/v2/guolingProject'

it('keeps two same-name invisible XLSX sources in one Word paragraph and a visible PPT in sync, including undo and removal', async () => {
  const left = '周一/名单.xlsx', right = '周二/名单.xlsx', word = '通知.docx', deck = '汇报.pptx'
  const [book, doc, ppt] = await Promise.all([
    roster(),
    applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [{ type: 'paragraph', text: '周一 17 人，周二 18 人' }] }),
    applyOfficeContent(undefined, { format: 'pptx', operation: 'create', slides: [{ title: '本周登记' }] }),
  ])
  const scope = await glxOfficeSession({ [left]: book, [right]: book, [word]: doc.bytes, [deck]: ppt.bytes })
  const initial = scope.snapshot()
  initial.canvas.blocks = [{ id: 'total', path: deck, shared: true, pageId: 'start', frame: { x: 0, y: 0, w: 600, h: 300, z: 1 } }]
  await scope.session.commit(initial, scope.session.revision)
  const from = (path: string) => ({ path, sheet: '原表', cell: 'B2', mode: 'live' })
  const first = await scope.bind(word, '17', from(left))
  await scope.bind(word, '18', from(right))
  await scope.bind(deck, '本周登记', { kind: 'docx', path: word, target: { kind: 'field', id: first.id }, mode: 'live' })
  function check(project: ProjectData, a: number, b: number) {
    const expected = '周一 ' + a + ' 人，周二 ' + b + ' 人'
    for (const name of [word, deck]) {
      const info = inspectOfficeFields(project.files[name] as Uint8Array)
      expect(info.paragraphs.some(p => p.text === expected)).toBe(true)
      expect(info.fields.every(f => !f.conflict)).toBe(true)
    }
    expect(project.bindings.links.map(l => l.from.path)).toEqual([left, right, word])
  }
  check(scope.snapshot(), 42, 42)
  const { call } = await scope.gateway()
  await call(left)
  await call(right)
  const depth = scope.owner.read().undoDepth
  await call(left, { edits: [{ sheet: '原表', cell: 'B2', value: 21 }] })
  check(scope.snapshot(), 21, 42)
  // The second read is still current for its own XLSX. Reproject the latest
  // Word revision, preserving the first writer's field in the same paragraph.
  await call(right, { edits: [{ sheet: '原表', cell: 'B2', value: 31 }] })
  expect(scope.owner.read().undoDepth).toBe(depth + 2)
  check(await scope.save(), 21, 31)
  check(await scope.history('undo'), 21, 42)
  check(await scope.history('redo'), 21, 31)
  const hidden = scope.snapshot()
  hidden.canvas.blocks = []
  await scope.session.commit(hidden, scope.session.revision)
  await scope.edit(left, [{ sheet: '原表', cell: 'B2', value: 22 }])
  const saved = await scope.save()
  expect(saved.canvas.blocks).toEqual([])
  check(saved, 22, 31)
}, 30000)
