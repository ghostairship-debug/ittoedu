// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { ProjectEditSession } from '../../src/core/v2/projectEdit'
import { executeGlxSourceTool } from '../../src/main/workbench/glx/GlxSourceTools'
import { applyDirectEdit, type DirectEditTarget } from '../../src/shared/html/v2/directEditFacade'
import { replayScriptBytes } from '../../src/shared/html/v2/organizeRemapVerify'

const source = '<!doctype html><style>.pass{padding:.3em} #late{color:maroon}</style>' +
  '<header>已手改</header><button id="early" class="pass">R&amp;D</button>' +
  '<button id="late" class="pass"><svg></svg>R&amp;D<em>加场</em></button>' +
  '<script>document.querySelector("#late").onclick=enter</script>'

const text = { kind: 'text', hit: { tag: 'button', id: 'late', rawText: 'R&D' } } as const
const color = { kind: 'css', selector: '#late', property: 'color' } as const
function project(html = source) {
  const path = 'entry.html'
  const session = new ProjectEditSession(modelToProjectData(createGlxModel({ title: '展览', files: { [path]: Buffer.from(html) } })))
  const read = () => session.snapshot().files[path] as string
  const patch = (input: object) => executeGlxSourceTool(session, { name: 'file.patch', input: { path, source: 'project', ...input } })
  return { session, read, patch }
}

function replacement(html: string, target: DirectEditTarget, value: string) {
  const draft = applyDirectEdit(html, target, value)
  if (draft.status === 'rejected') throw new Error(draft.reason)
  const { start: from, end: to, source: next } = draft
  return { oldText: html.slice(from, to), newText: next.slice(from, to + next.length - html.length), range: { from, to } }
}

it('patches two keyed sections together without changing a third button or introducing any author anchors', async () => {
  const item = (key: string) => '<section data-key="' + key + '"><button class="join">报名</button></section>'
  const html = '<style>.join{color:navy}</style>' + ['north', 'south', 'west'].map(item).join('')
  const { session, patch, read } = project(html)
  expect(await patch({ oldText: '报名', newText: '接受' })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  const edits = ['north', 'south'].map(key => ({ oldText: item(key), newText: item(key).replace('报名', '加入' + key) }))
  expect(await patch({ edits })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  expect(read()).toBe(html.replace(item('north'), edits[0]!.newText).replace(item('south'), edits[1]!.newText))
  expect(session.undoDepth).toBe(1)
  expect(await patch({ edits: [edits[0], { oldText: item('west'), newText: '误改' }] })).toMatchObject({ kind: 'error' })
  expect(read()).toContain(item('west'))
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(read()).toBe(html)
})

it('commits one literal and an existing CSS declaration as one reversible edit and preserves the event and inline SVG', async () => {
  const { session, patch, read } = project()
  const edits = [replacement(source, text, '问 <难> & 答'), replacement(source, color, 'tomato')]
  expect(await patch({ edits })).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const updated = read()
  expect(replayScriptBytes(updated)).toBe(0)
  expect(updated).not.toContain('data-cw-author')
  expect(updated).toContain('document.querySelector("#late").onclick=enter')
  const { window } = new JSDOM(updated)
  try {
    const late = window.document.querySelector('#late')!
    expect(late.outerHTML).toContain('<svg></svg>')
    expect(late.textContent).toBe('问 <难> & 答加场')
    expect(window.getComputedStyle(late).color).toBe('rgb(255, 99, 71)')
    expect(window.document.querySelector('#early')!.textContent).toBe('R&D')
    expect(window.document.querySelector('header')!.textContent).toBe('已手改')
  } finally { window.close() }
  expect(session.undoDepth).toBe(1)
  expect(session.undo()).toBe(true)
  expect(read()).toBe(source)
})

it('updates a local table rule in place without touching a peer cell or its shared class', () => {
  const html = '<style>td{color:gray}.mark {color:blue}</style><table><tbody><tr>' +
    '<td class="mark">首站</td><td>末站</td></tr></tbody></table>'
  const style = { ...color, selector: '.mark' }
  const changed = applyDirectEdit(html, style, 'green')
  expect(changed.source).toBe(html.replace('blue', 'green'))
  expect(applyDirectEdit(changed.source, style, 'maroon').source).toBe(html.replace('blue', 'maroon'))
})

it('rejects escaping a selected CSS value, a broken declaration and duplicate selector matches', () => {
  for (const value of ['red}button{color:gray', 'red;display:none', 'red</STYLE><script></script>'])
    expect(applyDirectEdit(source, color, value), value).toMatchObject({ status: 'rejected', source })
  const two = source.replace('</style>', '#late{color:lime}</style>')
  expect(applyDirectEdit(two, color, 'red')).toMatchObject({ status: 'rejected', source: two })
})

it('does not turn a computed caption into static markup even after a successful style edit', () => {
  const computed = source.replace('document.querySelector("#late").onclick=enter', 'document.querySelector("#late").textContent=calculate()')
  const styled = applyDirectEdit(computed, color, 'navy')
  expect(styled.status).toBe('applied')
  expect(applyDirectEdit(styled.source, text, '建议')).toMatchObject({ status: 'rejected', level: 'L3', source: styled.source })
})

it('keeps independent human edits and rejects both a competing caption and a stale location', async () => {
  const replacementText = replacement(source, text, '建议')
  const { patch, read } = project()
  expect(await patch({ oldText: '已手改', newText: '新开场' })).toMatchObject({ kind: 'read' })
  expect(await patch(replacementText)).toMatchObject({ kind: 'read' })
  expect(read()).toContain('新开场')
  expect(read()).toContain('<svg></svg>建议<em>加场</em>')
  expect(await patch({ ...replacementText, newText: '覆盖' })).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  const moved = project(source.replace('已手改', '插入了较长的手改段落'))
  expect(await moved.patch(replacementText)).toMatchObject({ kind: 'error', code: 'patch-conflict' })
  expect(moved.session.revision).toBe(0)
  expect(moved.read()).toContain('<svg></svg>R&amp;D<em>加场</em>')
})
