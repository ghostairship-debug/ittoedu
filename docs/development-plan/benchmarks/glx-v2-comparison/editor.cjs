'use strict'
// Attach to the visible HTML tab supplied by the runner. This module never opens
// a user profile, launches a model, writes the author's disk file or submits a turn.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
const from = '溪桥戏社', to = '雪岭剧坊'
const text = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const normalize = s => s.replace(/\r\n?/g, '\n')
const now = () => new Date().toISOString()
const save = (dir, name, value) => fs.writeFileSync(path.join(dir, name),
  typeof value === 'string' ? value : JSON.stringify(value, null, 2), { flag: 'wx' })

async function current(page, file) {
  return page.evaluate(async target => {
    const api = window.desktopAPI.documents
    const doc = (await api.list()).find(d => d.binding?.path === target)
    if (!doc) return null
    const { documentId, epoch, revision, dirty, model } = await api.read(doc.documentId)
    return { documentId, epoch, revision, dirty, source: model.source }
  }, path.resolve(file))
}

async function inspect(page, file, dir) {
  const before = JSON.parse(text(path.join(dir, 'before.json')))
  const disk = text(file), doc = await current(page, file)
  assert(doc && doc.dirty, '当前编辑器没有未存稿')
  assert(doc.documentId === before.documentId && doc.epoch === before.epoch && doc.revision > before.revision, '手改未落在同一文档')
  assert(disk === text(path.join(dir, 'disk.html')) && disk.includes(from) && !disk.includes(to), '磁盘基稿已改变')
  const original = before.dirty ? text(path.join(dir, 'recovered.html')) : disk
  assert(normalize(doc.source) === normalize(original.replaceAll(from, to)), '内存稿包含署名以外的变化')
  const { source, ...state } = doc
  return { source, state: { ...state, at: now(), diskOld: true, previousRevision: before.revision, occurrences: disk.split(from).length - 1 } }
}

async function change(page, file, dir, recovered) {
  // Use only on the isolated, newly created authoring sample. Keep this directory outside the author workspace.
  assert.equal(path.basename(file), 'index.html')
  const base = path.resolve(path.dirname(file)), dst = path.resolve(dir)
  assert(dst !== base && !dst.startsWith(base + path.sep), '证据目录不能放入作者工作区')
  fs.mkdirSync(dir, { recursive: true })
  const start = now()
  const tab = page.locator('.workspace-document-tabs').getByRole('tab').filter({ hasText: 'index.html' }).first()
  if (await tab.isVisible()) await tab.click()
  else await page.getByRole('tree', { name: '工作空间文件' }).getByRole('button', { name: 'index.html', exact: true }).dblclick()
  const views = page.getByRole('group', { name: 'HTML 视图', exact: true }).filter({ visible: true })
  await views.getByRole('button', { name: '源码', exact: true }).click()
  const editor = page.getByLabel('纯文本编辑', { exact: true }).filter({ visible: true })
  await editor.waitFor({ state: 'visible' })
  const disk = text(file), doc = await current(page, file)
  assert(disk.includes(from) && !disk.includes(to), '无法用这次署名替换，须人工核查署名来源')
  if (doc?.dirty) {
    assert(recovered && normalize(doc.source) === normalize(recovered) && recovered.includes(from) && !recovered.includes(to),
      '手改前编辑器与已保留的首轮未存稿不一致')
    save(dir, 'recovered.html', doc.source)
  } else assert(doc && normalize(doc.source) === normalize(disk), '手改前编辑器与磁盘不一致')
  const { source, ...state } = doc
  save(dir, 'before.json', { start, at: now(), ...state })
  save(dir, 'disk.html', disk)
  await editor.press('Control+a')
  await page.keyboard.insertText(normalize(source.replaceAll(from, to)))
  await views.getByRole('button', { name: '预览', exact: true }).click()
  const deadline = Date.now() + 10000
  while (Date.now() < deadline && !(await current(page, file))?.dirty) await pause(100)
  const result = await inspect(page, file, dir)
  save(dir, 'memory.html', result.source)
  save(dir, 'changed.json', result.state)
  return result.state
}

async function verify(page, file, dir, lane) {
  assert(['independent', 'internal', 'acp'].includes(lane))
  const { source, state } = await inspect(page, file, dir)
  const start = source.indexOf(to)
  assert(start >= 0)
  const unsavedText = source.slice(start, start + to.length)
  const context = lane === 'independent' ? { editor: { kind: 'untrusted', name: 'editor',
    value: JSON.stringify({ file: path.basename(file), dirty: state.dirty, unsavedText }) } } : undefined
  save(dir, 'before-send.json', { ...state, lane, context, contextBytes: context && Buffer.byteLength(JSON.stringify(context)) })
  return context
}

async function finish(page, file, dir) {
  const doc = await current(page, file), disk = text(file)
  const facts = { at: now(), diskNew: disk.includes(to), diskOld: disk.includes(from), editorOpen: !!doc,
    dirty: doc?.dirty, revision: doc?.revision, editorNew: doc?.source.includes(to), editorOld: doc?.source.includes(from),
    memMatchesDisk: doc && normalize(doc.source) === normalize(disk) }
  save(dir, 'after.json', facts)
  if (doc) save(dir, 'after-memory.html', doc.source)
  save(dir, 'after-disk.html', disk)
  return facts
}
module.exports = { change, verify, finish }
