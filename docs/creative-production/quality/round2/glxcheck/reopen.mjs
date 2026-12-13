// 仓库根目录执行 node --import tsx <本文件> <原件.glx> [原文字段 新文字段 构建目录 端口 原数据 新数据 [fill|html]]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { copyFile, mkdir, mkdtemp, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual as same } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { unzipSync } from 'fflate'
import { waitForMcpConnection } from '../../../../../src/shared/workbench/mcpConnection.ts'

const [input, before, after, app = 'output/q14/app', port = '45671', oldValue, newValue, property = 'prompt'] = process.argv.slice(2)
const fill = property === 'fill'
const html = property === 'html'
const extra = fill ? 'shape' : 'question'
assert(input?.endsWith('.glx') && (!before && !after || before && after && before !== after), '给定原件，可选一组改前和改后的文字')
const require = createRequire(import.meta.url)
const now = () => new Date().toISOString()
const base = resolve('output/q14/glxcheck')
await mkdir(base, { recursive: true })
const out = await mkdtemp(join(base, 'run-')), workspace = join(out, 'workspace')
const file = basename(input), copy = join(workspace, file)
console.log('RUN', out)
await mkdir(workspace)
await copyFile(input, copy)
const model = async () => JSON.parse(Buffer.from(unzipSync(await readFile(copy),
  { filter: entry => entry.name === 'project.json' })['project.json']).toString())
const json = (name, data) => writeFile(join(out, name + '.json'), JSON.stringify(data, null, 2) + '\n')
const [original, built] = await Promise.all([model(), stat(join(app, 'dist-electron/main/index.js'))])
const report = { start: now(), file, node: process.version, electron: require('electron/package.json').version,
  builtMain: built.mtime.toISOString(), revision: original.revision,
  pages: original.rootIds.map(id => original.instances[id].name),
  objects: Object.values(original.instances).reduce((counts, { definitionId: key }) => {
    counts[key] = (counts[key] ?? 0) + 1
    return counts
  }, {}) }

async function run(phase) {
  // 独立工作区只包含副本和它的导出。每次更换配置，退出后由下一个进程读磁盘。
  const profile = join(out, phase + '-profile'), handoff = await mkdtemp(join(tmpdir(), 'guoling-mcp-connect-'))
  const ready = join(handoff, 'ready.json')
  const env = { ...process.env, VITE_DEV_SERVER_URL: '', COURSEWARE_E2E_BACKGROUND: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(require('electron'), ['.', '--headless-mcp', '--permission=workspace', '--workspace=' + workspace,
    '--port=' + port, '--user-data-dir=' + profile, '--mcp-ready-file=' + ready, '--ready-json'],
    { cwd: resolve(app), windowsHide: true, env, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const exit = new Promise(resolve => child.once('exit', resolve))
  const client = new Client({ name: 'guoling-offline-check', version: '1' }, { capabilities: {} })
  const session = report[phase] = { pid: child.pid, start: now() }
  let transport
  try {
    const link = await waitForMcpConnection({
      read: () => readFile(ready, 'utf8').then(JSON.parse, err => { if (err.code !== 'ENOENT') throw err }),
      exit: () => child.exitCode === null ? undefined : { code: child.exitCode, signal: child.signalCode }
    })
    assert(link.ownership === 'owned' && !link.workspaceMismatch && link.pid === child.pid, '需要独立工作台进程')
    transport = new StreamableHTTPClientTransport(new URL(link.endpoint))
    await client.connect(transport)
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args })
      const value = response.structuredContent?.result ?? response.structuredContent ?? response.content
      await json(phase + '-' + name + (args.offset ? '-' + args.offset : ''), { args, value })
      if (response.isError || value.kind === 'error') throw Error(name + ' 调用失败，详见该步回执')
      return value.data ?? value.result
    }
    await call('tools.load', { names: ['surface.remix.inspect', 'course.productivity', 'document.export',
      ...(oldValue ? ['project.list', 'project.read', 'project.apply'] : [])] })
    const { target, kind, writable } = await call('file.open', { path: file })
    Object.assign(session, { opened: now(), kind, writable })
    const view = await call('surface.remix.inspect', { target, scope: 'course' })
    const { status, exportedRevision, currentRevision, warnings } = await call('document.export',
      { target, format: 'html-offline', destination: phase + '.html' })
    session.export = { at: now(), status, exportedRevision, currentRevision, warnings }
    assert.equal(exportedRevision, currentRevision)
    assert.equal(exportedRevision, phase === 'original' ? original.revision : report.save.savedRevision)
    if (!before) return
    const matches = view.fields.filter(f => f.original === (phase === 'original' ? before : after))
    if (html) {
      const { files } = await call('project.list', { project: target })
      const path = files.find(f => f.path.endsWith('.content.html')).path
      const { content } = await call('project.read', { project: target, path, full: true })
      const values = phase === 'original' ? [before, oldValue] : [after, newValue]
      session.field = { path, values, inFieldList: matches.length }
      for (const text of values) assert.equal(content.split(text).length, 2)
    } else if (oldValue) {
      let item, offset = 0
      while (!item && offset !== undefined) {
        const page = await call('project.list', { project: target, limit: 180, offset })
        item = page.files.find(f => f.path.endsWith(fill ? '-形状.data.json' : '-选择与反馈.data.json'))
        offset = page.nextOffset
      }
      assert(item, '未找到待修改的数据文件')
      const { content } = await call('project.read', { project: target, path: item.path, full: true })
      const source = JSON.parse(content)
      const value = fill ? source.style.fillColor : source.prompt
      session[extra] = { path: item.path, [property]: value }
      assert.equal(value, phase === 'original' ? oldValue : newValue)
      // 重复纹样只改第一格。
      if (phase === 'original') matches.splice(1)
    }
    if (!html) {
      assert.equal(matches.length, 1, '从 surface.remix.inspect 回执中选取一处唯一文字')
      session.field = matches[0]
    }
    if (phase === 'cold') assert.equal(session.field.owner, report.original.field.owner)
    if (phase === 'original') {
      const receipt = html
        ? (await call('project.apply', { project: target, path: session.field.path,
          edits: [{ old: before, new: after }, { old: oldValue, new: newValue }] })).receipt
        : await call('course.productivity', { target: view.target,
          request: { kind: 'fields', scope: 'course', replacements: { [session.field.id]: after } } })
      const { status, beforeRevision, revision, persistence, appliedChanges } = receipt
      report.edit = { at: now(), before, after, status, beforeRevision, revision, persistence, appliedChanges }
      assert.equal(status, 'applied')
      if (oldValue && !html) {
        const { receipt: edit } = await call('project.apply', {
          project: target, path: session[extra].path, edits: [{ old: oldValue, new: newValue }] })
        report[extra + 'Edit'] = { at: now(), before: oldValue, after: newValue, status: edit.status,
          beforeRevision: edit.beforeRevision, revision: edit.revision, appliedChanges: edit.appliedChanges }
        assert.equal(edit.status, 'applied')
      }
      const saved = await call('file.save', { target })
      const { savedRevision, currentRevision, dirty, warnings } = saved
      report.save = { at: now(), status: saved.status, savedRevision, currentRevision, dirty, warnings }
      assert(!dirty && savedRevision === currentRevision && savedRevision === (report[extra + 'Edit']?.revision ?? revision))
    }
  } finally {
    await transport?.terminateSession().catch(() => {})
    await client.close().catch(() => {})
    if (child.connected) child.send({ type: 'mcp-stop' })
    session.exitCode = await Promise.race([exit, new Promise(r => setTimeout(() => r('timeout'), 15000).unref())])
    if (session.exitCode === 'timeout') child.kill()
    session.end = now()
    await unlink(ready).catch(err => { if (err.code !== 'ENOENT') throw err })
    await rmdir(handoff)
    assert.equal(session.exitCode, 0)
  }
}

try {
  await run('original')
  if (before) {
    const edited = await model()
    const ids = [...new Set([...Object.keys(original.instances), ...Object.keys(edited.instances)])]
    const changed = ids.filter(id => !same(original.instances[id], edited.instances[id]))
    report.diff = { revision: edited.revision, changed,
      changedFrames: changed.filter(id => !same(original.instances[id]?.frame, edited.instances[id]?.frame)),
      changedRootOrder: !same(original.rootIds, edited.rootIds), changedAssets: !same(original.assets, edited.assets) }
    await run('cold')
    console.log('完成', report.diff, report.cold.field)
  }
} catch (error) {
  report.error = error.message
  throw error
} finally {
  report.end = now()
  await json('reopen', report)
}
