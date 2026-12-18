import { describe, expect, it } from 'vitest'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'
import { planProgramScriptMerge } from '../../src/shared/html/programScriptMerge'
import { planProgramMemberMerge } from '../../src/renderer/documents/programMemberMerge'

const base = `const pins=[{id:"west",name:"门",x:90,y:120},{id:"east",name:"门",x:530,y:120}];
const areas=[{id:"east",x:520,y:110},{id:"west",x:80,y:110}];
const color="#ffce72";`
const move = (text: string) => text.replace('530,y:120', '749,y:171').replace('520,y:110', '739,y:161')
const revise = (text: string) => text.replace(/\[(\{[^}]+\}),(\{[^}]+\})\]/g, '[$2,$1]')
  .replace(/x:(\d+),y:(\d+)/g, 'y:$2,x:$1').replace('#ffce72', '#fa9076')
const local = move(base), remote = revise(base), expected = revise(local)

describe('returning a program copy', () => {
  it('keeps the local variable with its use when an external helper replaces a conditional', () => {
    const original = `const title = '星光工坊'
const limit = 3
function update(n: number) {
  const left = limit - n
  return left < 0 ? '现场候补' : '可以报名'
}
const submit = (n: number) => n <= limit`
    const mine = original.replace('星光工坊', '光学实验室').replace('现场候补', '南门候补')
    const incoming = `const title = '星光工坊'
const limit = 3
function trial(n: number) { return n > limit ? '去北廊' : '可以报名' }
function update(n: number) { return trial(n) }
const submit = (n: number) => trial(n)`
    const plan = planProgramMemberMerge('src/main.ts', original, mine, incoming)
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(mine)
    for (const h of plan.conflicts) h.resolution = h.remote
    expect(mergedDocumentSource(plan)).toBe(incoming.replace('星光工坊', '光学实验室'))
  })

  it.each(['html', 'module'] as const)('follows both lists by key after row and property reordering in %s', kind => {
    const wrap = (text: string) => kind === 'html' ? '<script type="module">' + text + '</script>' : text
    const plan = planProgramScriptMerge(wrap(base), wrap(local), wrap(remote), kind)
    expect(plan.conflicts).toEqual([])
    expect(mergedDocumentSource(plan)).toBe(wrap(expected))
  })

  it('keeps non-overlapping changes when two authors moved the same x coordinate', () => {
    const plan = planProgramScriptMerge(base, local, remote.replace('530', '380'))
    expect(plan.conflicts).toMatchObject([{ label: 'pins · id:"east" · x', base: '530', local: '749', remote: '380' }])
    expect(mergedDocumentSource(plan)).toBe(expected)
    plan.conflicts[0].resolution = '380'
    expect(mergedDocumentSource(plan)).toBe(expected.replace('749', '380'))
  })

  it.each(['html', 'module'] as const)('does not use an identical sibling as the common version in %s', kind => {
    const wrap = (text: string) => kind === 'html'
      ? '<script type="module">' + text + '</script><script type="module">' + base + '</script>'
      : 'function hall(){' + text + '}\nfunction second(){' + base + '}'
    const plan = planProgramScriptMerge(wrap(base), wrap(local), wrap(remote), kind)
    expect(plan.conflicts).toHaveLength(1)
    expect(mergedDocumentSource(plan)).toBe(wrap(local))
    plan.conflicts[0].resolution = plan.conflicts[0].remote
    expect(mergedDocumentSource(plan)).toBe(wrap(remote))
  })

  it('retains the whole ambiguous list for choice and still merges unrelated edits', () => {
    const duplicate = (text: string) => text.replaceAll('"west"', '"east"')
    const plan = planProgramScriptMerge(duplicate(base), duplicate(local), duplicate(remote))
    expect(plan.conflicts).toHaveLength(2)
    expect(mergedDocumentSource(plan)).toBe(duplicate(local).replace('#ffce72', '#fa9076'))
  })
})
