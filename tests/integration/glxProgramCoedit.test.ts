// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { captureComponentOperation } from '../../src/core/drivers/courseV10Operations'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'

const path = 'entry.html'
const source = '<!doctype html><html><head><style>#go{color:navy}</style></head><body><h1>旧标题</h1><button id="go">前往</button><script>go.onclick=()=>go.disabled=true</script></body></html>'
const selected = '前往'
async function openProgram() {
  await loadBuiltinComponentSource('guoling.html-program')
  const root = await mkdtemp(join(tmpdir(), 'glx-coedit-'))
  const host = new DocumentHostService(join(root, 'state'))
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }))
  const project = createBlankProgramProject(), instanceId = project.rootIds[0]!
  project.instances[instanceId]!.data = { html: source }
  const { documentId, epoch } = await host.internalAPI.create({ kind: 'course-v10', project, resources: { assets: {}, components: {} } }, '试印.glx')
  const session = host.registry.get(documentId)
  const current = () => session.read()
  const html = () => {
    const { model } = current()
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    return (model.project.instances[instanceId]!.data as { html: string }).html
  }
  const human = async (old: string, value: string) => {
    const { model, revision } = current()
    if (model.kind !== 'course-v10') throw new Error('Expected GLX')
    const command = captureComponentOperation(model.project, [{ type: 'data.set', instanceId, path: ['html'], value: html().replace(old, value) }])
    expect(await host.internalAPI.dispatch({ documentId, epoch, baseRevision: revision, actor: 'human', operationId: randomUUID(),
      mutation: { type: 'command', command } })).toMatchObject({ status: 'applied' })
  }
  const begin = async (coeditProgram = true, select = true, observed = true) => {
    const start = html().indexOf(selected)
    const field = courseAuthorFieldTarget(instanceId, { instanceId, kind: 'text', initialValue: selected, authorKey: 'go',
      sourceRegion: { kind: 'data', path: ['html'], start, end: start + selected.length, encoding: 'html-text' },
      bindingStatus: 'bound', binding: { kind: 'dom', baseline: selected, textIndex: 0,
        path: [{ tag: 'body', index: 0 }, { tag: 'button', index: 1, attributes: { id: 'go' } }] } })
    const runId = randomUUID(), selection = select ? [field] : []
    await host.tools.beginRun({ runId, actor: 'agent', holdHumanEditing: true, coeditProgram,
      documents: [{ documentId, selection, writable: [{ kind: 'document' }, ...selection] }] })
    const stop = () => host.tools.stop(runId)
    const project = await host.tools.issueTarget(runId, documentId, { kind: 'document' })
    const tool = (name: string, input: object) => host.tools.execute(runId, randomUUID(), { name, input })
    if (select) {
      const handle = await host.tools.issueTarget(runId, documentId, field, { readOnly: true })
      await host.tools.previewTarget(runId, handle, 500)
      if (observed) host.tools.observeProgramFiles(runId, current(), [path])
    }
    const apply = (edits: { old: string; new: string }[]) => tool('project.apply', { project, path, edits })
    return { tool, stop, apply }
  }
  const history = (type: 'undo' | 'redo') => host.internalAPI.dispatch({ documentId, epoch, actor: 'human',
    baseRevision: current().revision, operationId: randomUUID(), mutation: { type } })
  return { begin, human, history, html, current }
}

it('keeps whole generation read-only and maps local source edits over unsaved work, undo and redo', async () => {
  const h = await openProgram()
  for (const [ordinary, selected] of [[true, false], [false, true]] as const) {
    const generation = await h.begin(ordinary, selected)
    expect(h.current().humanEditingBlocked).toBe(true)
    await generation.stop()
  }
  await h.human('旧标题', '第一版')
  const run = await h.begin()
  try {
    expect(h.current().humanEditingBlocked).toBe(false)
    await h.human('第一版', '新的现场标题')
    const apply = await run.apply([{ old: 'color:navy', new: 'color:olive' }, { old: 'disabled=true', new: 'disabled=false' }])
    expect(apply, JSON.stringify(apply)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    expect(h.html()).toContain('新的现场标题')
    expect(h.html()).toContain('color:olive')
    expect(h.html()).toContain('disabled=false')
    expect(h.current()).toMatchObject({ dirty: true, undoDepth: 3 })
    await h.history('undo')
    expect(h.html()).toBe(source.replace('旧标题', '新的现场标题'))
    await h.history('redo')
    expect(h.html()).toContain('color:olive')
    expect(await run.tool('project.read', { path, query: 'olive' })).toMatchObject({ kind: 'read' })
    await h.human('新的现场标题', '定稿')
    const second = await run.apply([{ old: 'color:olive', new: 'color:teal' }])
    expect(second, JSON.stringify(second)).toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    expect(h.html()).toContain('color:teal')
    expect(h.html()).toContain('定稿')
  } finally { await run.stop() }
})

it('quotes the committed source after sequential edits and keeps old pagination distinct from the new location', async () => {
  const h = await openProgram()
  await h.human('旧标题', '🪁未存的标题' + '说明'.repeat(220))
  const run = await h.begin()
  try {
    const before = h.html(), end = before.indexOf('</script>')
    const old = await run.tool('project.read', { path, limit: end })
    expect(old).toMatchObject({ kind: 'read', data: { nextOffset: end } })
    const changes = [{ old: 'disabled=true', new: 'disabled=false' }, { old: 'navy', new: 'darkblue' },
      { old: 'color:darkblue', new: 'color:lime' }]
    const result = await run.apply(changes)
    const current = h.html(), revision = h.current().revision
    expect(result).toMatchObject({ kind: 'read', data: { commit: 'committed', updatedSource: {
      revision, path, total: current.length, offsetUnit: 'utf-16-code-unit',
      excerpts: [{ offset: current.indexOf('color:lime') }, { offset: current.indexOf('disabled=false') }],
      read: { tool: 'project.read', input: { offset: current.indexOf('</script>'), path, refresh: true } },
    } } })
    if (result.kind !== 'read') throw Error('Expected committed patch')
    const { excerpts, read } = (result.data as { updatedSource: {
      excerpts: { excerpt: string; excerptOffset: number }[]; read: { input: object }
    } }).updatedSource
    for (const item of excerpts) {
      expect(item.excerpt).toBe(current.slice(item.excerptOffset, item.excerptOffset + item.excerpt.length))
      expect(item.excerpt.length).toBeLessThanOrEqual(241)
    }
    expect(excerpts[0]!.excerpt).toContain('color:lime')
    expect(excerpts[1]!.excerpt).toContain('disabled=false')
    expect(await run.tool('project.read', { path, offset: end })).toMatchObject({
      kind: 'read', data: { content: before.slice(end), staleSnapshot: true } })
    expect(await run.tool('project.read', read.input)).toMatchObject({
      kind: 'read', data: { revision, content: current.slice(current.indexOf('</script>')), basis: 'current' } })
  } finally { await run.stop() }
})

it('shows the changed end of a long replacement even when its first screen is unchanged', async () => {
  const h = await openProgram(), prefix = '🌿'.repeat(180), old = prefix + '下午集合'
  await h.human('旧标题', old)
  const run = await h.begin()
  try {
    const result = await run.apply([{ old, new: prefix + '上午集合' }])
    expect(result).toMatchObject({ kind: 'read', data: { updatedSource: {
      excerpts: [{ excerpt: expect.stringContaining('上午集合') }],
    } } })
  } finally { await run.stop() }
})

it('shows both source readings for an overlap and never applies the other half of a late patch', async () => {
  const h = await openProgram()
  const run = await h.begin()
  try {
    await h.human('navy', 'purple')
    const change = await run.apply([{ old: 'disabled=true', new: 'disabled=false' }, { old: 'color:navy', new: 'color:olive' }])
    expect(change).toMatchObject({ kind: 'error', code: 'target-conflict', message: expect.stringContaining('purple') })
    expect(change).toMatchObject({ message: expect.stringContaining('olive') })
    expect(h.html()).toBe(source.replace('navy', 'purple'))
    expect(h.current().undoDepth).toBe(1)
  } finally { await run.stop() }
})

it.each([false, true])('does not let an unchanged selected field authorize replacing other, newer source (batch %s)', async batch => {
  const h = await openProgram()
  const run = await h.begin()
  try {
    await h.human('旧标题', '作者新稿')
    const change = { path, content: source.replace('color:navy', 'color:olive') }
    const result = await run.tool('project.apply', batch ? { operations: [change] } : change)
    expect(result.kind === 'error' || result.kind === 'read' && (result.data as { commit?: string }).commit === 'not_committed').toBe(true)
    expect(h.html()).toBe(source.replace('旧标题', '作者新稿'))
    expect(h.current().undoDepth).toBe(1)
  } finally { await run.stop() }
})

it.each(['alias', 'dynamic', 'listing', 'batch alias'] as const)('does not promote an unseen full-source write to the latest manual revision (%s)', async mode => {
  const h = await openProgram()
  const run = await h.begin(true, true, mode !== 'dynamic')
  try {
    await h.human('旧标题', '署名修订')
    if (mode === 'listing') expect(await run.tool('project.list', {})).toMatchObject({ kind: 'read' })
    const target = mode.includes('alias') ? 'roots/01-Web 程序.content.html' : path
    const change = { path: target, content: source.replace('color:navy', 'color:teal') }
    const result = await run.tool('project.apply', mode === 'batch alias' ? { operations: [change] } : change)
    expect(h.html()).toBe(source.replace('旧标题', '署名修订'))
    expect(result.kind === 'error' || result.kind === 'read' && (result.data as { commit?: string }).commit === 'not_committed').toBe(true)
    expect(await run.tool('project.read', { path: target })).toMatchObject({ kind: 'read', data: { content: expect.stringContaining('署名修订') } })
    expect(await run.tool('project.apply', { path: target, edits: [{ old: 'color:navy', new: 'color:teal' }] }))
      .toMatchObject({ kind: 'read', data: { commit: 'committed' } })
    expect(h.html()).toContain('署名修订')
  } finally { await run.stop() }
})
