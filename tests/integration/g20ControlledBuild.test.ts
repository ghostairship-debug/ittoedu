// @vitest-environment node
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readWorkflowSource } from '../../src/main/workbench/projectFiles/readWorkflowSource'
import { readViteBuild } from '../../src/main/workbench/htmlImport/localViteBuild'
import { compileDelivery } from '../../src/core/delivery'
import { compileHtmlModules } from '../../src/main/workbench/htmlImport/compileHtmlModules'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('reads authorized candidates without executing the author scripts or following directory escapes', async () => {
  const f = await htmlGlxFixture('<script src="main.js"></script>')
  const outside = path.join(f.root, 'outside')
  await fs.mkdir(outside)
  await fs.writeFile(path.join(outside, 'private.js'), 'secret')
  await fs.symlink(outside, f.file('link'), process.platform === 'win32' ? 'junction' : 'dir')
  const privatePath = path.join(outside, 'private.js')
  const body = 'throw new Error("candidate was executed")'
  await fs.writeFile(f.file('main.js'), body)
  await fs.writeFile(f.file('package.json'), JSON.stringify({ scripts: { build: 'node main.js' } }))
  expect(await readViteBuild(f.workspace)).toBeUndefined()
  for (const name of ['../outside/private.js', privatePath, 'link/private.js']) {
    await expect(f.host.tools.workflowSource(f.runId, name)).rejects.toThrow('授权工作空间外')
  }
  const snapshot = await f.workflow({ from: 'entry.html' })
  const project = await f.reopen(snapshot.documentId)
  expect(project.files['main.js']).toBe(body)
  expect(decodeURIComponent((await compileDelivery(project)).html)).toContain('candidate was executed')
  expect(Object.keys(project.files)).not.toContain('link/private.js')
})

it('discards an in-flight read after cancellation without applying it or restarting the source owner', async () => {
  const f = await htmlGlxFixture('<p>正文</p>')
  const controller = new AbortController()
  let reads = 0
  await expect(readWorkflowSource({
    from: 'entry.html', fileAccess: { workspaceRoot: f.workspace, permission: 'workspace' }, signal: controller.signal,
    currentSource: async () => { reads++; controller.abort(new Error('stopped')); return '<p>旧稿</p>' },
  })).rejects.toThrow('stopped')
  expect(reads).toBe(1)
  expect(f.host.registry.listIdentities()).toEqual([])
  expect(await fs.readFile(f.sourcePath, 'utf8')).toContain('正文')
})

it('retains independent saved artifacts after source changes and rechecks current bytes after previous syntax failures', async () => {
  const f = await htmlGlxFixture('<script type="module" src="app.js"></script>')
  const name = 'app.js'
  await fs.writeFile(f.file(name), 'export const value = ;')
  const check = async () => {
    const source = await f.host.tools.workflowSource(f.runId, name)
    return compileHtmlModules({ entry: name, files: { [name]: source.text! } })
  }
  for (const _ of [1, 2]) expect(await check()).toMatchObject({ artifact: { diagnostics: [{ severity: 'error', file: name }] } })
  const next = 'document.body.textContent="当前版本"'
  await fs.writeFile(f.file(name), next)
  expect(await check()).toMatchObject({ status: 'ready', artifact: { diagnostics: [] } })
  const snapshot = await f.workflow({ from: 'entry.html' })
  await fs.writeFile(f.file(name), 'document.body.textContent="下一版"')
  const project = await f.reopen(snapshot.documentId)
  expect(project.files[name]).toBe(next)
  expect(decodeURIComponent((await compileDelivery(project)).html)).toContain('当前版本')
})

it('compiles a large real source with opaque literal bytes intact', async () => {
  const payload = Buffer.alloc(2_100_000, 253).toString('base64')
  const source = 'export const content="' + payload + '"'
  const result = await compileHtmlModules({ entry: 'file.js', files: { 'file.js': source } })
  if (result.status !== 'ready') throw new Error('Large source was rejected')
  expect(result.artifact.diagnostics).toEqual([])
  expect(result.artifact.modules!['file.js'].code.includes(payload)).toBe(true)
})
