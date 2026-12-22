// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { expect, it, onTestFinished, vi } from 'vitest'
import { frozenImageRoles } from '../../src/main/workbench/images/frozenImageRoles'
import { openingImageHint } from '../../src/main/workbench/images/openingImageHint'
import type { ExecutionSelectionSnapshot } from '../../src/shared/workbench/executionSettings'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('stores an unfinished module, lets the author repair it and reopens the working source', async () => {
  const f = await htmlGlxFixture('<script type="module" src="./main.js"></script>')
  const initial = await f.workflow({ from: 'entry.html' })
  const edit = await f.edit(initial.documentId)
  const broken = 'export default function('
  expect(await edit('file.write', { path: 'main.js', mode: 'create', content: broken }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(await edit('file.read', { path: 'main.js' })).toMatchObject({ kind: 'read', data: { content: broken } })
  expect(await edit('file.patch', { path: 'main.js', oldText: broken, newText: 'document.body.dataset.ok=42' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const page = await f.offline(await f.reopen(initial.documentId))
  expect(await page.evaluate(() => document.body.dataset.ok)).toBe('42')
})

it('hands a paged query hit to an exact current-body edit without confusing match offsets with text offsets', async () => {
  const content = '<h1>更新🪴</h1><p>更新</p>'
  const f = await htmlGlxFixture(content)
  const initial = await f.workflow({ content })
  const edit = await f.edit(initial.documentId)
  const path = 'index.html'
  const hit = await edit('file.grep', { path, query: '更新', offset: 1, limit: 1 })
  expect(hit).toMatchObject({ kind: 'read', data: { offsetUnit: 'match', matches: [{ path }] } })
  if (hit.kind !== 'read') throw new Error('Expected a search hit')
  const { range, version } = (hit.data as { matches: { range: { from: number; to: number }; version: string }[] }).matches[0]!
  expect(range.from).toBe(content.lastIndexOf('更新'))
  expect(await edit('file.read', { path, version, offset: range.from, limit: range.to - range.from }))
    .toMatchObject({ kind: 'read', data: { content: '更新', offsetUnit: 'utf-16-code-unit' } })
  expect(await edit('file.patch', { path, expectedVersion: version, oldText: '更新', newText: '已完成', range }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(await edit('file.patch', { path, expectedVersion: version, oldText: '更新', newText: '误改' }))
    .toMatchObject({ kind: 'error', code: 'version-conflict' })
  const project = await f.reopen(initial.documentId)
  expect(project.files[path]).toBe('<h1>更新🪴</h1><p>已完成</p>')
})

it('resolves a module alias, a shared dependency and a local image while keeping the HTML and script editable', async () => {
  const html = '<script type="importmap">{"imports":{"value":"./helper.js"}}</script>'
    + '<img id="photo"><script type="module" src="./behavior.js"></script>'
  const f = await htmlGlxFixture(html)
  const business = 'import {value} from "value";import picture from "./picture.svg";document.body.dataset.result=value;document.querySelector("#photo").src=picture;'
  await fs.writeFile(f.file('behavior.js'), business)
  await fs.writeFile(f.file('helper.js'), 'export const value = 11;')
  await fs.writeFile(f.file('picture.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="16"><rect width="24" height="16"/></svg>')
  const initial = await f.workflow({ from: 'entry.html' })
  const project = await f.reopen(initial.documentId)
  expect(project.files['behavior.js']).toBe(business)
  expect(project.files['entry.html']).toBe(html)
  const page = await f.offline(project)
  expect(await page.evaluate(() => document.body.dataset.result)).toBe('11')
  expect(await page.locator('img').evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(24)
})

it('discloses frozen image readiness and reasons through the media family without credentials or provider execution', async () => {
  const connection = { id: 'private-connection', revision: 1, provider: 'openai', protocol: 'chatgpt-responses', baseURL: 'https://chatgpt.com/backend-api/codex',
    auth: { kind: 'oauth', credentialRef: 'private-credential-ref' }, accountId: 'private-account',
    billing: { kind: 'unknown' }, capabilities: { stream: 'unknown', tools: 'unknown', vision: 'unknown', reasoning: 'unknown' } } as const
  let editReady = false, generateReady = true
  const snapshot = vi.fn(async (role: ExecutionSelectionSnapshot['role']): Promise<ExecutionSelectionSnapshot> => {
    if (role === 'imageEdit' && !editReady || role === 'imageGenerate' && !generateReady) throw new Error('private-credential-ref must never become a public error')
    return { role, profileRevision: 1, profileUpdatedAt: '', connection, model: 'private-model', parameters: {} }
  })
  const roles = frozenImageRoles(snapshot)
  const execute = vi.fn(async () => { throw new Error('Discovery must not execute an image request') })
  const { root, workspace } = await htmlGlxFixture('<main>图像</main>')
  const gateway = new DocumentHostService(path.join(root, 'discovery')).tools
  gateway.configureHostServices({
    beginRun: grant => roles.beginRun(grant.runId),
    images: { describe: runId => roles.describe(runId), selection: (runId, _documentId, operation) => roles.selection(runId, operation),
      run: execute, read: execute, stop: execute, readResource: execute },
  })
  await gateway.beginRun({ runId: 'behavior', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: workspace } })
  onTestFinished(async () => {
    for (const id of ['behavior', 'blank', 'no-images', 'editing', 'read-only']) await gateway.stop(id)
  })
  editReady = true
  const families = await gateway.availableToolFamilies('behavior'), media = families.find(family => family.family === 'media')!
  expect(media.description).toContain('生成：已配置')
  expect(media.description).toContain('编辑：不可用')
  expect(media.description).toContain('开始时图片连接尚未接通')
  expect(media.description).toContain('已配置不代表供应商真实执行成功')
  await gateway.describeRun('behavior')
  expect(await gateway.availableToolFamilies('behavior')).toEqual(families)
  expect(snapshot).toHaveBeenCalledTimes(2)
  expect(execute).not.toHaveBeenCalled()
  for (const privateFact of ['private-credential-ref', 'private-connection', 'private-account', 'private-model']) expect(JSON.stringify(families)).not.toContain(privateFact)
  editReady = false
  await gateway.beginRun({ runId: 'blank', actor: 'agent', documents: [], fileAccess: { permission: 'workspace', workspaceRoot: workspace } })
  const hint = openingImageHint(gateway.runImageRoles('blank'))
  expect(hint).toContain('image.generate')
  expect(hint).not.toMatch(/image\.edit|private-/)
  const toolsFor = async (id: string, expected: string[]) => {
    const generation = (names: readonly string[]) => names.filter(name => name === 'image.generate' || name === 'image.edit')
    expect(generation(await gateway.discoverRunToolNames(id))).toEqual(expected)
    await gateway.loadToolFamilies(id, ['media'], ['image.generate', 'image.edit', 'image.preview'])
    const names = (await gateway.describeRun(id)).map(tool => tool.name)
    expect(generation(names)).toEqual(expected)
    expect(names).toContain('image.preview')
    expect(names).not.toContain('image.status')
    for (const name of ['image.generate', 'image.edit'])
      expect((await gateway.resolveRunTool(id, name))?.name).toBe(expected.includes(name) ? name : undefined)
  }
  generateReady = false
  await toolsFor('blank', ['image.generate'])
  const start = (runId: string) => gateway.beginRun({ runId, actor: 'agent', documents: [],
    fileAccess: { permission: 'workspace', workspaceRoot: workspace } })
  await start('no-images')
  editReady = true
  expect(gateway.runImageRoles('no-images')).toMatchObject({ generate: { status: 'unavailable' }, edit: { status: 'unavailable' } })
  await toolsFor('no-images', [])
  await start('editing')
  expect(gateway.runImageRoles('editing')).toMatchObject({ generate: { status: 'unavailable' }, edit: { status: 'configured' } })
  expect(gateway.runImageRoles('blank')).toMatchObject({ generate: { status: 'configured' }, edit: { status: 'unavailable' } })
  await toolsFor('editing', ['image.edit'])
  await gateway.beginRun({ runId: 'read-only', actor: 'agent', documents: [], fileAccess: { permission: 'read-only', workspaceRoot: workspace } })
  expect(gateway.runImageRoles('read-only')).toBeUndefined()
  expect(execute).not.toHaveBeenCalled()
})
