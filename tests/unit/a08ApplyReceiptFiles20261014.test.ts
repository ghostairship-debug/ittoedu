// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { committedFact, modelToolResult } from '../../src/core/tools/modelToolResult'
import { block, glxProjectGateway } from '../helpers/glxProjectGateway'

const path = '原件/互动.html'
const code = '<main>人工保留正文</main><script src="interaction.js"></script>'
const dependency = '原件/interaction.js'
const script = 'window.example = "独立依赖"'
const source = 'project'
const create = { name: 'file.write', input: { source, mode: 'create', path, content: code } }

it('returns a usable source version for immediate editing without echoing page content or dependencies', async () => {
  const h = await glxProjectGateway({ [dependency]: script })
  const ticket = randomUUID()
  const result = modelToolResult(create.name, await h.host.tools.execute(h.runId, ticket, create))
  const expected = { documentId: h.documentId, epoch: h.epoch, status: 'applied', beforeRevision: 0, revision: 1,
    operationId: h.host.tools.operationIdentity(h.runId, ticket), persistence: 'recoverable' }
  expect(committedFact(create.name, result)).toMatchObject(expected)
  expect(result).toMatchObject({ kind: 'read', data: { path, version: expect.any(String), ...expected } })
  expect(JSON.stringify(result)).not.toMatch(/人工保留正文|interaction\.js|独立依赖/)
  if (result.kind !== 'read') throw Error(JSON.stringify(result))
  const { version } = result.data as { version: string }
  const replaced = await h.write(path, code.replace('人工', '新稿'), version)
  expect(replaced).toMatchObject({ kind: 'read', data: { path, beforeRevision: 1, revision: 2, status: 'applied' } })
  expect(h.snapshot().files).toMatchObject({ [path]: code.replace('人工', '新稿'), [dependency]: script })
  expect((await h.history('undo')).files[path]).toBe(code)
  expect((await h.history('undo')).files).not.toHaveProperty([path])
})

it('recovers the committed source fact and never adopts an intervening human change as the next baseline', async () => {
  const h = await glxProjectGateway()
  const ticket = randomUUID(), gateway = h.host.tools
  const receipt = await gateway.execute(h.runId, ticket, create)
  if (receipt.kind !== 'read') throw Error(JSON.stringify(receipt))
  const { version } = receipt.data as { version: string }
  expect((await h.readSource(path)).version).toBe(version)
  await h.humanWrite(path, '用户继续编辑')
  const before = h.owner.read()
  expect(await gateway.lookup(h.runId, ticket, create)).toEqual(receipt)
  expect(await gateway.execute(h.runId, ticket, create)).toEqual(receipt)
  const changed = { ...create, input: { ...create.input, content: '新内容' } }
  expect(await gateway.execute(h.runId, ticket, changed)).toMatchObject({ kind: 'error', code: 'operation-payload-mismatch' })
  expect(await h.write(path, '不能覆盖', version)).toMatchObject({ kind: 'error', code: 'version-conflict' })
  expect(h.owner.read()).toEqual(before)
  const current = await h.readSource(path)
  expect(current).toMatchObject({ content: '用户继续编辑', revision: 2 })
  expect(current.version).not.toBe(version)
  expect(await h.write(path, '基于新稿完成', current.version)).toMatchObject({ kind: 'read', data: { beforeRevision: 2, revision: 3 } })
})

it('preserves final geometry in the layout receipt and replays it exactly once after a later move', async () => {
  const h = await glxProjectGateway({ [path]: code, [dependency]: script })
  const input = h.request([
    { op: 'block.place', block: block('left', path, 'start', 0) },
    { op: 'block.place', block: block('right', path, 'start', 500) },
    { op: 'block.move', blockId: 'right', x: -20, y: 60 },
  ])
  const result = modelToolResult('project.edit', await h.tool('project.edit', input))
  expect(committedFact('project.edit', result)).toMatchObject({ documentId: h.documentId, epoch: h.epoch, operationId: input.operationId,
    beforeRevision: 0, revision: 1, status: 'applied', persistence: 'recoverable' })
  expect(result).toMatchObject({ kind: 'read', data: {
    pageCount: 1, overlaps: [{ pageId: 'start', rect: { x: 0, y: 60, w: 300, h: 180 }, area: 54000 }],
    outOfBounds: [{ blockId: 'right', left: 20, right: 0 }],
  } })
  expect(JSON.stringify(result)).not.toMatch(/人工保留正文|独立依赖/)
  await h.human([{ op: 'block.move', blockId: 'right', x: 500, y: 90 }])
  const after = h.owner.read()
  expect(modelToolResult('project.edit', await h.tool('project.edit', input))).toEqual(result)
  expect(h.owner.read()).toEqual(after)
  expect((await h.section('canvas')).blocks.find(item => item.id === 'right')?.frame).toMatchObject({ x: 500, y: 90 })
})

it('discovers private copies of page and child sources by identity after same-title duplication and reorder', async () => {
  const h = await glxProjectGateway({ [path]: code, [dependency]: script })
  await h.human([
    { op: 'block.place', block: { ...block('author', path), shared: false } },
    { op: 'state.add', state: { id: 'shown', pageId: 'start', name: '显示', visibleBlockIds: ['author'] } },
  ])
  const receipt = await h.change([
    { op: 'page.duplicate', pageId: 'start', newPageId: 'clone', path: '副本.html' },
    { op: 'page.move', pageId: 'clone', index: 0 },
  ])
  expect(receipt.pageCount).toBe(2)
  const pages = (await h.section('deck')).pages
  expect(pages[0]).toMatchObject({ id: 'clone', path: '副本.html', title: pages[1].title })
  const { blocks, states } = await h.section('canvas')
  const child = blocks.find(item => item.pageId === 'clone')!
  expect(child.path).not.toBe(path)
  expect(states.find(item => item.pageId === 'clone')?.visibleBlockIds).toEqual([child.id])
  const read = await h.readSource(child.path)
  expect(read.content).toBe(code)
  expect(await h.write(child.path, '只改副本', read.version)).toMatchObject({ kind: 'read', data: { revision: 3 } })
  const committed = await h.save()
  expect(committed.files).toMatchObject({ [path]: code, [child.path]: '只改副本', [dependency]: script })
  expect((await h.history('undo')).files[child.path]).toBe(code)
  expect((await h.history('redo')).files[child.path]).toBe('只改副本')
})

it('rejects a conflicting source creation without rebinding the already observed path', async () => {
  const h = await glxProjectGateway({ [path]: code })
  const observed = await h.readSource(path)
  const before = h.owner.read()
  const collision = await h.tool(create.name, { ...create.input, path: path.toUpperCase(), content: '不应同名覆盖' })
  expect(collision).toMatchObject({ kind: 'error', code: 'already-exists' })
  expect(committedFact(create.name, collision)).toBeNull()
  expect(h.owner.read()).toEqual(before)
  expect(await h.patch(path, { expectedVersion: observed.version, oldText: '人工', newText: '编辑' }))
    .toMatchObject({ kind: 'read', data: { path, status: 'applied', revision: 1 } })
})

it.each(['documentId', 'epoch', 'revision'])('does not publish a commit for mismatched host %s', async field => {
  const h = await glxProjectGateway()
  const before = h.owner.read()
  const expected = { documentId: h.documentId, epoch: h.epoch, revision: 0, [field]: field === 'revision' ? 1 : randomUUID() }
  const ticket = randomUUID()
  const call = { ...create, input: { ...create.input, project: h.documentId } }
  const failure = await h.host.tools.execute(h.runId, ticket, call, expected)
  expect(failure).toMatchObject({ kind: 'error', code: 'stale-revision' })
  expect(committedFact(create.name, failure)).toBeNull()
  expect(await h.host.tools.lookup(h.runId, ticket, call, expected)).toBeNull()
  if (field === 'documentId') {
    // Without an explicit selector, the host document ID itself must resolve under this grant.
    expect(await h.host.tools.execute(h.runId, randomUUID(), create, expected)).toMatchObject({ kind: 'error', code: 'target-required' })
  }
  expect(h.owner.read()).toEqual(before)
})
