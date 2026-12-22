// @vitest-environment node
import { expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { applyDirectEdit } from '../../src/shared/html/v2/directEditFacade'
import { HtmlTextDrafts } from '../../src/renderer/documentFiles/html/htmlTextDrafts'
import { programTextLookup } from '../../src/shared/html/programTextBindings'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'

const replace = (html: string, id: string) => applyDirectEdit(html,
  { kind: 'text', hit: { tag: 'p', id, rawText: '原文' } }, '新文')

it('writes static HTML when an unrelated function receives an ID and only mutates a detached object', () => {
  const script = `<script>
    function detached(id) { return {} }
    detached('x').textContent = 'Other'
    const local = detached('y')
    local.innerText = '原文'
    function paint(document) { document.getElementById('y').textContent = 'Other' }
    paint({ getElementById: detached })
  </script>`
  const source = '<p id="x">原文</p><p id="y">原文</p>' + script
  const first = replace(source, 'x')
  expect(first.status).toBe('applied')
  const second = replace(first.source, 'y')
  expect(second.source).toBe('<p id="x">新文</p><p id="y">新文</p>' + script)
  expect(replayScriptBytes(second.source)).toBe(0)
})

it('follows the returned DOM lookup, including its real argument and lexical binding', () => {
  const script = `<script>
    const active = true
    const get = (ignored, key) => document.getElementById(key)
    const label = get('a', 'b')
    label.textContent = active ? '原文' : '其他'
    function local(label) { label.innerText = '独立' }
    local({})
    function bySelector(selector) { const label = document.querySelector(selector); return label }
    bySelector('#c').textContent = '原文'
  </script>`
  const source = '<p id="a">原文</p><p id="b">原文</p><p id="c">原文</p>' + script
  const changed = replace(source, 'a')
  expect(changed.status).toBe('applied')
  expect(changed.source).toBe(source.replace('原文', '新文'))
  for (const id of ['b', 'c']) {
    const edit = replace(changed.source, id)
    expect(edit).toMatchObject({ status: 'rejected', source: changed.source, reason: 'script-overwrites-text' })
    const drafts = new HtmlTextDrafts()
    drafts.restore([{ source: changed.source, from: 0, to: 0, original: '原文', value: '新文', authoring: {
      authorKey: id, record: { kind: 'text', overrides: {}, binding: { kind: 'dom', baseline: '原文', textIndex: 0,
        path: [{ tag: 'body', index: 1 }, { tag: 'p', index: id === 'b' ? 1 : 2, attributes: { id } }] } },
    } }])
    expect(drafts.prepare(changed.source)).toEqual({ ready: false, source: changed.source })
    expect(drafts.read()).toMatchObject([{ value: '新文', issue: expect.stringContaining('源码') }])
  }
  const { window } = new JSDOM(changed.source, { runScripts: 'dangerously' })
  try {
    expect([...window.document.querySelectorAll('p')].map(p => p.textContent)).toEqual(['新文', '原文', '原文'])
    expect(replayScriptBytes(changed.source)).toBe(0)
  } finally { window.close() }
})

it('does not authorize a matching program value once a helper repaints the same target', () => {
  const source = '<p id="target"></p><script>const data={label:"原文"};' +
    'document.getElementById("target").textContent=data.label;'
  const hit = { rawText: '原文', domPath: [{ name: 'body', index: 1 }, { name: 'p', index: 0 }] }
  expect(programTextLookup(source + '</script>', [])(hit)).toMatchObject({ key: 'label' })
  const repainted = source + 'const find=(key)=>document.querySelector(key);find("#target").textContent="原文";</script>'
  expect(programTextLookup(repainted, [])(hit)).toBeNull()
})

it('distinguishes one unconfirmed writer from competing scripts without promoting either to a writable field', () => {
  const html = '<output id="count">12</output>'
  const hit = { rawText: '12', domPath: [{ name: 'body', index: 1 }, { name: 'output', index: 0 }] }
  const helper = { path: 'draw.js', text: 'const display={n:12};const get=id=>document.getElementById(id);get("count").textContent=display.n;' }
  const direct = { path: 'main.js', text: 'const config={n:12};document.getElementById("count").textContent=config.n;' }
  expect(programTextLookup(html, [helper], 'describe')(hit)).toMatchObject({ key: 'n' })
  expect(programTextLookup(html, [helper])(hit)).toMatchObject({ key: 'n' })
  const indirect = { ...helper, text: helper.text.replace('=>document.getElementById(id)', '=>{const el=document.getElementById(id);return el}') }
  expect(programTextLookup(html, [indirect], 'describe')(hit)).toBeUndefined()
  expect(programTextLookup(html, [indirect])(hit)).toBeNull()
  for (const modules of [[helper, direct], [direct, helper], [{ path: 'both.js', text: helper.text + direct.text }]]) {
    expect(programTextLookup(html, modules, 'describe')(hit)).toBeNull()
    expect(programTextLookup(html, modules)(hit)).toBeNull()
  }
})
