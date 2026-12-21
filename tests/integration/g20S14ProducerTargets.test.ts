// @vitest-environment node
import { expect, it } from 'vitest'
import { hostToolCatalog } from '../../src/core/tools/HostExtensions'
import { describeTools } from '../../src/core/tools/ToolCatalog'
import { containsTarget } from '../../src/core/tools/ToolTargets'
import { projectEditInputSchema } from '../../src/core/v2/projectEdit'
import { block, page, programSession } from '../helpers/glxProgramSession'

const pageTarget = { kind: 'course-surface' as const, surfaceId: 'start' }
const selected = { kind: 'course-instance' as const, surfaceId: 'start', instanceId: 'card' }
const files = { 'index.html': '<h1>标题</h1>', 'card.html': '<p>卡片</p>', 'detail.html': '<p>详情</p>' }

it('discovers pages and exact named states without widening state ownership to the base page or siblings', async () => {
  const h = await programSession(files)
  expect(await h.project([
    { op: 'page.add', page: page('next', 'detail.html') },
    { op: 'block.place', block: block('card', 'card.html') },
    { op: 'state.add', state: { id: 'a', name: '揭示', pageId: 'start', visibleBlockIds: ['card'] } },
    { op: 'state.add', state: { id: 'b', name: '隐藏', pageId: 'start', visibleBlockIds: [] } },
  ])).toMatchObject({ kind: 'read' })
  const target = { ...pageTarget, stateId: 'a' }
  const { model } = h.owner.read()
  expect(containsTarget(target, { ...selected, stateId: 'a' }, model)).toBe(true)
  expect(containsTarget(target, selected, model)).toBe(false)
  expect(containsTarget(target, { ...selected, stateId: 'b' }, model)).toBe(false)
  expect(containsTarget(target, { ...selected, stateId: 'missing' }, model)).toBe(false)
  expect(containsTarget(target, { ...pageTarget, surfaceId: 'next' }, model)).toBe(false)
  expect(await h.raw('read', { section: 'deck' })).toMatchObject({ kind: 'read',
    data: { content: { pages: [{ path: 'index.html' }, { path: 'detail.html' }] } } })
  expect(await h.raw('read', { section: 'canvas' })).toMatchObject({ kind: 'read',
    data: { content: { states: [{ id: 'a', visibleBlockIds: ['card'] }, { id: 'b', visibleBlockIds: [] }] } } })
  const gateway = h.host.tools
  await gateway.beginRun({ runId: 'state', actor: 'agent', documents: [{ documentId: h.documentId, writable: [target] }] })
  try {
    const handle = await gateway.issueTarget('state', h.documentId, { ...selected, stateId: 'a' })
    const readonly = await gateway.issueTarget('state', h.documentId, { ...selected, stateId: 'a' }, { readOnly: true })
    for (const [name, target, writable] of [['selected', handle, true], ['readonly', readonly, false]] as const) {
      expect(await gateway.execute('state', name, { name: 'inspect', input: { target } }))
        .toMatchObject({ kind: 'read', data: { kind: 'course-instance', writable } })
    }
    const broad = { operationId: 'broad', expectedRevision: h.session.revision,
      operations: [{ op: 'page.update', pageId: 'start', patch: { title: '越权' } }] }
    expect(await gateway.execute('state', 'overwrite', { name: 'project.edit', input: broad })).toMatchObject({ kind: 'error' })
    expect(h.owner.read().undoDepth).toBe(1)
  } finally { await gateway.stop('state') }
})

it('re-reads a page after human changes and rejects a stale handle after removal of its placed original', async () => {
  const h = await programSession(files)
  const gateway = h.host.tools
  const owner = await gateway.issueTarget(h.runId, h.documentId, pageTarget)
  await h.project([{ op: 'block.place', block: block('card', 'card.html') }])
  const card = await gateway.issueTarget(h.runId, h.documentId, selected)
  const old = h.snapshot()
  old.deck.pages[0].title = '人工标题'
  await h.session.commit(old, h.session.revision)
  const refreshed = await h.tool('file.read', { target: owner, view: 'raw' })
  if (refreshed.kind !== 'read') throw Error(JSON.stringify(refreshed))
  const current = refreshed.data as { target: string; text: string }
  expect(current.target).not.toBe(owner)
  expect(JSON.parse(current.text).title).toBe('人工标题')
  await h.project([{ op: 'block.place', block: block('second', 'detail.html') }])
  expect(h.snapshot().deck.pages[0].title).toBe('人工标题')
  const project = h.snapshot()
  project.canvas.blocks = project.canvas.blocks.filter(item => item.id !== 'card')
  await h.session.commit(project, h.session.revision)
  expect(await h.tool('file.read', { target: card, view: 'raw' })).toMatchObject({ kind: 'error', code: 'target-conflict' })
  expect(h.owner.read().undoDepth).toBe(4)
})

it('reports real overlap and page overflow in the committed receipt without rejecting or replaying a placement', async () => {
  const h = await programSession(files)
  const a = block('a', 'card.html'), b = block('b', 'detail.html')
  b.frame.x = 600
  b.frame.w = 1000
  const input = { operationId: 'placement', expectedRevision: h.session.revision,
    operations: [{ op: 'block.place', block: a }, { op: 'block.place', block: b }] }
  const result = await h.tool('project.edit', input)
  expect(result).toMatchObject({ kind: 'read', data: { status: 'applied', revision: 1,
    overlaps: expect.arrayContaining([expect.objectContaining({ area: 70 * 360 })]),
    outOfBounds: [expect.objectContaining({ pageId: 'start', blockId: 'b', right: 320 })] } })
  expect(await h.tool('project.edit', input)).toEqual(result)
  expect(h.owner.read().undoDepth).toBe(1)
  expect(h.snapshot().canvas.blocks).toHaveLength(2)
})

it('publishes supported image options and validates GLX placement operations', () => {
  for (const name of ['image.generate', 'image.edit'] as const) {
    const tool = hostToolCatalog.find(tool => tool.name === name)!
    const input = { target: 'document-handle', prompt: 'draw a diagram', ...(name === 'image.edit' ? { references: ['image-handle'] } : {}) }
    for (const quality of ['auto', 'low', 'medium', 'high']) {
      expect(tool.inputSchema.safeParse({ ...input, output: { size: '1536x1024', quality, format: 'png', background: 'opaque' } }).success).toBe(true)
    }
    expect(tool.inputSchema.safeParse({ ...input, output: { size: 'auto', background: 'transparent' } }).success).toBe(true)
    for (const unsupported of [{ moderation: 'auto' }, { format: 'jpeg' }, { format: 'webp' }, { quality: 'xhigh' }, { quality: 'max' }]) {
      expect(tool.inputSchema.safeParse({ ...input, output: unsupported }).success).toBe(false)
    }
    const schema = JSON.stringify(describeTools([name])[0].schema)
    for (const forbidden of ['moderation', 'jpeg', 'webp', 'xhigh', 'max']) expect(schema).not.toContain(`"${forbidden}"`)
    expect(schema).toContain('png')
  }
  const base = { operationId: 'place', expectedRevision: 0 }
  const placement = { op: 'block.place', block: block('card', 'card.html') }
  expect(projectEditInputSchema.safeParse({ ...base, operations: [placement] }).success).toBe(true)
  expect(projectEditInputSchema.safeParse({ ...base, operations: [{ ...placement, template: { text: '旧输入' } }] }).success).toBe(false)
})
