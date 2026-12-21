// @vitest-environment node
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { freezeTaskInputs } from '../../src/main/workbench/delegation/freezeTaskInputs'
import { patchHtmlAuthoringRecords, readHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'
import { projectModel } from '../helpers/glxOfficeSession'
import { programSession } from '../helpers/glxProgramSession'

const text = (id: string, baseline: string, value: string) => ({
  kind: 'text' as const, binding: { kind: 'dom' as const, path: [{ tag: 'p', index: 0, attributes: { id } }], baseline },
  overrides: { text: value },
})

it('keeps a conditional caption at its stable owner without rewriting equal sibling and script literals', () => {
  const html = '<main><div id="red"><strong>未填写</strong></div><div id="blue"><strong>未填写</strong></div>'
    + '<span id="score">0</span></main><script>function show(node,x){node.querySelector("strong").textContent=x?x:"未填写"}'
    + 'const result=document.getElementById("score");result.textContent=score</script>'
  const next = patchHtmlAuthoringRecords(html, { red: { kind: 'text', binding: { kind: 'dom', baseline: '未填写',
    path: [{ tag: 'body', index: 1 }, { tag: 'main', index: 0 }, { tag: 'div', index: 0, attributes: { id: 'red' } }, { tag: 'strong', index: 0 }] },
    overrides: { text: '请补全' } } })
  expect(next).toBe(html.replace('未填写', '请补全'))
  expect(readHtmlAuthoringRecords(next)).toEqual({})
})

it('keeps an inline child edit within its srcdoc and refuses to redirect to an equal parent caption', () => {
  const parent = '<p id="title">题签</p>'
  const html = parent + '<iframe id="card" srcdoc="&lt;p id=title&gt;题签&lt;/p&gt;"></iframe>'
  const record = { ...text('title', '题签', '子页新题签'), scope: { 'html:frame': '/id:card' } }
  const next = patchHtmlAuthoringRecords(html, { label: record })
  expect(next.startsWith(parent)).toBe(true)
  expect(next.slice(parent.length)).toContain('子页新题签')
  expect(readHtmlAuthoringRecords(next)).toEqual({})
  expect(() => patchHtmlAuthoringRecords(parent, { label: record })).toThrow()
})

it('freezes the current unsaved label and edits that exact source through GLX lookup without changing the frozen input', async () => {
  const path = 'entry.html'
  const html = '<b id="heading"></b><script>document.getElementById("heading").textContent="夜间"</script>'
  const h = await programSession({ [path]: html })
  await h.save('当前.glx')
  await h.author(path, '夜间', '入夜之后')
  expect(h.owner.read().dirty).toBe(true)
  const filename = join(h.root, '当前.glx')
  expect(await h.host.readOpenedSource(filename)).toBeUndefined()
  const sibling = await h.host.createGlx(projectModel({ [path]: '<p>其它工程内容</p>' }))
  await h.host.saveGlx(sibling.documentId, join(h.root, '其它.glx'))
  const inputs = await freezeTaskInputs([filename], {
    assertActive() {}, isMaterial: () => false, material: async () => { throw Error('不应读取附件') },
    authorize: value => h.host.agentFiles.authorizeTaskInput({ runId: h.runId, permission: 'workspace', workspaceRoot: h.root }, value),
    opened: file => h.host.readOpenedTaskInput(file),
    disk: async () => { throw Error('必须使用当前稿') },
  })
  expect(inputs.every(f => f.source.startsWith(filename + '#project:'))).toBe(true)
  expect(inputs.some(f => new TextDecoder().decode(f.bytes).includes('其它工程内容'))).toBe(false)
  const frozen = inputs.find(f => f.name.endsWith('/' + path))!
  expect(new TextDecoder().decode(frozen.bytes)).toBe(html.replace('夜间', '入夜之后'))
  expect(frozen.version).toBe('document:' + h.documentId + ':' + h.epoch + ':' + h.session.revision)
  const found = await h.file('grep', { path, query: '入夜之后' })
  expect(found.matches).toHaveLength(1)
  expect(found.matches[0].excerpt).toContain('入夜之后')
  await h.file('patch', { path, range: found.matches[0].range, oldText: '入夜之后', newText: '夜幕降临' })
  expect((await h.file('read', { path })).content).toBe(html.replace('夜间', '夜幕降临'))
  expect(new TextDecoder().decode(frozen.bytes)).toBe(html.replace('夜间', '入夜之后'))
  expect((await h.history('undo')).files[path]).toBe(html.replace('夜间', '入夜之后'))
})
