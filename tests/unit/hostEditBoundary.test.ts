// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { applySourceEdits, planSourceEdit } from '../../src/core/tools/sourceEdit'
import { DocumentHostService } from '../../src/main/workbench/DocumentHostService'
import { liveField, readHtmlTextOverrides, writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { liveTarget } from '../../src/shared/html/liveTarget'

const list = '<main></main><script>const rows=["甲题","乙题"];document.querySelector("main").innerHTML=rows.map(row=>`<article><i>${row}</i><b>Click</b></article>`).join("")</script>'

function page(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window.document
}

function manual(base: string, selector: string) {
  const el = page(base).querySelector(selector)!
  const field = liveField(base, liveTarget(el, el.firstChild))
  expect(field?.override).toBe(true)
  const source = field!.replace('手改')
  return async (oldText: string, newText: string) => applySourceEdits(source, await planSourceEdit({
    source, base, filename: 'page.html', operationId: randomUUID(), version: '1', edit: { oldText, newText },
  })).source
}

it('共用按钮换字后按同行标签回放单条手改，重排仍跟随，标签重复时拒绝', async () => {
  const edit = manual(list, 'article b')
  const source = await edit('Click', 'Play')
  expect(readHtmlTextOverrides(source)).toMatchObject([{ before: 'Play', after: '手改', guard: { up: 1, path: [0], text: '甲题' } }])
  expect(page(source).querySelector('main')!.textContent).toBe('甲题手改乙题Play')
  const moved = await edit('["甲题","乙题"]', '["乙题","甲题"]')
  expect(page(moved).querySelector('main')!.textContent).toBe('乙题Click甲题手改')
  await expect(edit('乙题', '甲题')).rejects.toThrow('局部手改冲突')
})

it('两行同值的独立字段不能被当成共享模板', async () => {
  const base = list.replace('["甲题","乙题"]', '[{q:"甲题",v:"Click"},{q:"乙题",v:"Click"}]')
    .replace('${row}', '${row.q}').replace('Click</b>', '${row.v}</b>')
  const source = writeHtmlTextOverrides(base, [{ selector: 'body > main > article:nth-child(1) > b',
    index: 0, before: 'Click', after: '手改', guard: { up: 1, path: [0], text: '甲题' } }])
  const plan = await planSourceEdit({ base, source, filename: 'a.html', version: '1', operationId: randomUUID(),
    edit: { oldText: 'v:"Click"},{q:"乙题",v:"Click"', newText: 'v:"Play"},{q:"乙题",v:"Play"' } })
  expect(() => applySourceEdits(source, plan)).toThrow('局部手改冲突')
})

it('仅有序号且行已互换时，即使两处改字不重叠或按钮同名也不能转给另一行', async () => {
  const base = '<main><p>甲 Click</p><p>乙 Click</p></main>'
  const source = writeHtmlTextOverrides(base, [{ selector: 'main > p:nth-child(1)', index: 0, before: '甲 Click', after: '甲 手改' }])
  const plan = await planSourceEdit({ base, source, filename: 'a.html', version: '1', operationId: randomUUID(),
    edit: { oldText: '<p>甲 Click</p><p>乙 Click</p>', newText: '<p>乙 Click</p><p>甲 Click</p>' } })
  expect(() => applySourceEdits(source, plan)).toThrow('局部手改冲突')
  const sameBtn = '<main><article><i>甲题</i><b>Click</b></article><article><i>乙题</i><b>Click</b></article></main>'
  const sameBtnSource = writeHtmlTextOverrides(sameBtn, [{ selector: 'main > article:nth-child(1) > b', index: 0, before: 'Click', after: '手改' }])
  const swapPlan = await planSourceEdit({ base: sameBtn, source: sameBtnSource, filename: 'a.html', version: '1', operationId: randomUUID(),
    edit: { oldText: '<article><i>甲题</i><b>Click</b></article><article><i>乙题</i><b>Click</b></article>',
      newText: '<article><i>乙题</i><b>Click</b></article><article><i>甲题</i><b>Click</b></article>' } })
  expect(() => applySourceEdits(sameBtnSource, swapPlan)).toThrow('局部手改冲突')
  const nested = '<main><article><i>甲题</i><button>Click</button><button>Help</button></article><article><i>乙题</i><button>Click</button><button>Help</button></article></main>'
  const nestedSource = writeHtmlTextOverrides(nested, [{ selector: 'main > article:nth-child(1) > button:nth-child(2)', index: 0, before: 'Click', after: '手改' }])
  const nestedSwap = await planSourceEdit({ base: nested, source: nestedSource, filename: 'a.html', version: '1', operationId: randomUUID(),
    edit: { oldText: '<article><i>甲题</i><button>Click</button><button>Help</button></article><article><i>乙题</i><button>Click</button><button>Help</button></article>',
      newText: '<article><i>乙题</i><button>Click</button><button>Help</button></article><article><i>甲题</i><button>Click</button><button>Help</button></article>' } })
  expect(() => applySourceEdits(nestedSource, nestedSwap)).toThrow('局部手改冲突')
})

it.each([
  ['<main id="main"></main><script>const ref={description:"Snow"};main.innerHTML=`<b class="east">${ref.description}</b><b class="west">${ref.description}</b>`;main.onclick=()=>alert(ref.description)</script>', '.east', 'Snow'],
  ['<main></main><script>const rows=[{id:"a"},{id:"b"}];document.querySelector("main").innerHTML=rows.map(row=>`<article data-key="${row.id}"><b>Click</b></article>`).join("")</script>', '[data-key="b"] b', 'Click'],
])('具名目标 %s 的同处手改不能被旧补丁覆盖', async (base, selector, oldText) => {
  await expect(manual(base, selector)(oldText, 'Play')).rejects.toThrow('局部手改冲突')
})

async function draft(original: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'host-edit-'))
  const file = path.join(root, 'draft.md'), runId = randomUUID()
  await writeFile(file, original)
  const host = new DocumentHostService(path.join(root, 'journal'))
  const { documentId, epoch } = await host.open(file)
  const session = host.registry.get(documentId)
  await host.tools.beginRun({ runId, actor: 'agent', documents: [{ documentId, writable: [{ kind: 'document' }] }] })
  onTestFinished(async () => {
    await host.tools.stop(runId)
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const human = (source: string) => session.execute({ documentId, epoch, actor: 'human', operationId: randomUUID(),
    baseRevision: session.readIdentity().revision, mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
  const tool = (name: string, input: object) => host.tools.execute(runId, randomUUID(), { name, input })
  const read = async (target: string, options: object = {}) => {
    const r = await tool('file.read', { target, limit: 64000, ...options })
    if (r.kind !== 'read') throw new Error(JSON.stringify(r))
    return { ...r.data as { target: string; text: string }, cursor: r.nextCursor }
  }
  const target = await host.tools.issueTarget(runId, documentId, { kind: 'document' })
  return { host, runId, documentId, human, tool, read, target, source: () => session.read().model.source }
}

const long = 'Title A\n' + 'X'.repeat(68000) + '\nFooter A'
const applied = { kind: 'document-operation', result: { status: 'applied' } }

it('两页读齐后异处合并，冲突后重读整文档目标可精确续改', async () => {
  const f = await draft(long)
  const first = await f.read(f.target)
  const last = await f.read(first.target, { cursor: first.cursor })
  expect([first.text.length, last.text.length]).toEqual([64000, 4017])
  await f.human(long.replace('Footer A', 'Footer H'))
  const write = (content: string) => f.tool('file.write', { target: last.target, mode: 'replace', content })
  await expect(write(long.replace('Title A', 'Title B'))).resolves.toMatchObject(applied)
  expect(f.source()).toBe(long.replace('Title A', 'Title B').replace('Footer A', 'Footer H'))
  await expect(write(long.replace('Footer A', 'Footer Z'))).resolves.toMatchObject({ kind: 'error' })
  const { target } = await f.read(last.target)
  await expect(f.tool('file.patch', { target, oldText: 'Footer H', newText: 'Footer J' })).resolves.toMatchObject(applied)
  expect(f.source()).toBe(long.replace('Title A', 'Title B').replace('Footer A', 'Footer J'))
})

it('原始只读整稿句柄不会在重读后取得写权', async () => {
  const f = await draft('旧稿')
  const ref = await f.host.tools.issueTarget(f.runId, f.documentId, { kind: 'document' }, { readOnly: true })
  await f.human('当前稿')
  const { target } = await f.read(ref)
  expect(await f.tool('file.patch', { target, oldText: '当前稿', newText: '错写' })).toMatchObject({ kind: 'error', code: 'not-authorized' })
  expect(f.source()).toBe('当前稿')
})

it('跨修订和有缺口的分页不能拼成完整基稿', async () => {
  const f = await draft(long)
  await f.read(f.target)
  await f.human(long.replace('Footer A', 'Footer B'))
  const prefix = await f.read(f.target, { limit: 63999 })
  const { target } = await f.read(prefix.target, { offset: 64000 })
  await f.human(long.replace('Footer A', 'Footer H'))
  await expect(f.tool('file.write', { target, mode: 'replace', content: long.replace('Title A', 'Title B').replace('Footer A', 'Footer B') }))
    .resolves.toMatchObject({ kind: 'error' })
  expect(f.source()).toBe(long.replace('Footer A', 'Footer H'))
})

it.each(['前插', '同处', '删除'])('精确选区连续写入保护 · %s', async mode => {
  const original = '说明\n标题甲\n署名', f = await draft(original)
  const target = await f.host.tools.issueTarget(f.runId, f.documentId, { kind: 'markdown-range', from: 3, to: 6 })
  const changed = mode === '前插' ? '新增\n' + original : original.replace('标题甲', mode === '同处' ? '标题乙' : '')
  await f.human(changed)
  for (const content of ['新标题', '第二版标题'])
    expect(await f.tool('text.replace', { target, content })).toMatchObject(mode === '前插' ? applied : { kind: 'error' })
  if (mode !== '前插') {
    const read = await f.tool('file.read', { target })
    if (read.kind === 'read') expect(await f.tool('text.replace', { target: (read.data as { target: string }).target, content: '错写' })).toMatchObject({ kind: 'error' })
    else expect(read.kind).toBe('error')
  }
  expect(f.source()).toBe(mode === '前插' ? '新增\n说明\n第二版标题\n署名' : changed)
})
