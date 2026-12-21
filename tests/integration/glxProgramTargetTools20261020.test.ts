// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { page, block, programSession } from '../helpers/glxProgramSession'
import { projectModel } from '../helpers/glxOfficeSession'

const path = '课堂.html'
const other = '别页.html'
const modulePath = '共用/活动.html'
const html = '<h1>待改</h1>'

it('edits only the delegated page through the Gateway and keeps one reversible source after reopening', async () => {
  const h = await programSession({ [path]: html, [other]: html, [modulePath]: html })
  expect(await h.project([
    { op: 'page.add', page: page('other', other) },
    { op: 'block.place', block: block('a', modulePath) },
    { op: 'block.place', block: block('b', modulePath, 'other') },
  ])).toMatchObject({ kind: 'read' })
  const tools = h.host.tools
  const grant = await tools.prepareNativeDocument(h.runId, { path })
  expect(grant.target).toEqual({ kind: 'course-surface', surfaceId: 'start' })
  const runId = randomUUID()
  await tools.beginRun({ runId, actor: 'agent', delegatedBy: { runId: h.runId, jobId: randomUUID() }, delegatedDocument: grant,
    documents: [{ documentId: h.documentId, writable: [grant.target], selection: [grant.target] }] })
  try {
    const edit = (path: string) => tools.execute(runId, randomUUID(), { name: 'file.patch',
      input: { path, source: 'project', oldText: '待改', newText: '已改' } })
    expect(await edit(path)).toMatchObject({ kind: 'read', data: { path, status: 'applied' } })
    expect(await edit(other)).toMatchObject({ kind: 'error' })
    expect(await edit(modulePath)).toMatchObject({ kind: 'error' })
  } finally { await tools.stop(runId) }
  expect(h.owner.read().undoDepth).toBe(2)
  expect((await h.history('undo')).files[path]).toBe(html)
  await h.history('redo')
  expect((await h.save()).files).toEqual({ [path]: '<h1>已改</h1>', [other]: html, [modulePath]: html })
})

it('does not let a project selector route an authorized write into another open document', async () => {
  const h = await programSession({ [path]: html })
  const outside = await h.host.createGlx(projectModel({ [path]: html }))
  expect(await h.raw('patch', { project: outside.documentId, path, oldText: '待改', newText: '越界' }))
    .toMatchObject({ kind: 'error' })
  expect(h.host.registry.get(outside.documentId).read().revision).toBe(outside.revision)
  expect(h.snapshot().files[path]).toBe(html)
})

it('commits no new entry or destination if one of the admitted files is absent', async () => {
  const h = await programSession({ [path]: html, [other]: html })
  const before = h.snapshot()
  expect(await h.project([
    { op: 'page.add', page: page('other', other), index: 0 },
    { op: 'block.place', block: block('missing', modulePath, 'other') },
  ])).toMatchObject({ kind: 'error' })
  expect(h.snapshot()).toEqual(before)
  expect(h.owner.read().undoDepth).toBe(0)
})
