import { expect, it } from 'vitest'
import { mergeGlxSource, planGlxSourceMerge } from '../../src/shared/html/v2/mergeGlxSource'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'

it.each([true, false])('keeps an edited SVG label on the same element after reordering (external move %s)', incoming => {
  const a = '<text id="north" x="12">入口</text>'
  const b = '<text id="west" x="54">入口</text>'
  const edited = a.replace('入口', '北门')
  const svg = (...tags: string[]) => '<svg>' + tags.join('') + '</svg>'
  const left = svg(edited, b), right = svg(b, a)
  const result = mergeGlxSource('map.svg', svg(a, b), incoming ? left : right, incoming ? right : left)
  expect(result).toBe(svg(b, edited))
})

it('uses the known id when a neighbour moves and changes its attributes', () => {
  const base = '<svg><text id="a">A</text><text x="1">A</text></svg>'
  const remote = '<svg><text x="2">A</text><text id="a">A</text></svg>'
  expect(mergeGlxSource('map.svg', base, base.replace('A', 'B'), remote))
    .toBe('<svg><text x="2">A</text><text id="a">B</text></svg>')
  expect(mergeGlxSource('map.svg', base, base.replace('1">A', '1">B'), remote)).toBeUndefined()
})

it.each([true, false])('follows a unique SVG tag without an id when a neighbour moves and changes (external move %s)', incoming => {
  const base = '<svg><text x="12">入口</text><text x="54">入口</text></svg>'
  const edit = base.replace('入口', '北门')
  const moved = '<svg><text x="55">入口</text><text x="12">入口</text></svg>'
  const merge = (other: string) => mergeGlxSource('map.svg', base, incoming ? edit : other, incoming ? other : edit)
  expect(merge(moved)).toBe('<svg><text x="55">入口</text><text x="12">北门</text></svg>')
  expect(merge('<svg><text x="54">入口</text><text x="90">入口</text></svg>')).toBeUndefined()
})

it('still combines a fill change with an unrelated SVG insertion', () => {
  const base = '<svg><rect width="12" fill="red"/><text x="24">入口</text></svg>'
  const inserted = base.replace('<svg>', '<svg><circle r="1"/>')
  expect(mergeGlxSource('map.svg', base, base.replace('red', 'blue'), inserted)).toBe(inserted.replace('red', 'blue'))
})

it('allows independent edits to a stationary label when appending a shape', () => {
  const base = '<svg><text id="home" fill="red" x="12">Home</text></svg>'
  const remote = base.replace('12', '18').replace('</svg>', '<circle r="1"/></svg>')
  expect(mergeGlxSource('map.svg', base, base.replace('red', 'blue'), remote)).toBe(remote.replace('red', 'blue'))
})

it.each([
  ['<circle r="1"/>', 'x="12" fill="red"'],
  ['<text x="83">Title</text>', 'x="12" fill="red"'],
  ['<text fill="red" x="18">Street</text>', 'fill="red" x="12"'],
])('keeps independent fill and coordinate edits after inserting %s', (tag, attrs) => {
  const base = '<svg><text ' + attrs + '>Home</text><text x="54">School</text></svg>'
  const local = base.replace('red', 'blue')
  const insert = (source: string) => source.replace('<svg>', '<svg>' + tag).replace('54', '56')
  const incoming = insert(base)
  const expected = insert(local)
  expect(mergeGlxSource('map.svg', base, local, incoming)).toBe(expected)
  expect(mergeGlxSource('map.svg', base, incoming, local)).toBe(expected)
})

it.each([
  ['<text fill="red" x="12">Home</text><text x="54">School</text>',
    '<text fill="red" x="12">Street</text><text x="54">School</text><text fill="red" x="18">Home</text>'],
  ['<g id="home"><text fill="red">Home</text></g><g id="school"></g>',
    '<g id="home"></g><g id="school"><text fill="red">Home</text></g>'],
])('does not recolor a replacement label using the original opening tag %s', (before, after) => {
  const base = '<svg>' + before + '</svg>'
  const incoming = '<svg>' + after + '</svg>'
  const local = base.replace('red', 'blue')
  expect(mergeGlxSource('map.svg', base, local, incoming)).toBeUndefined()
  expect(mergeGlxSource('map.svg', base, incoming, local)).toBeUndefined()
})

it('does not silently transfer an edit when another SVG label has taken its place', () => {
  const base = '<svg><text id="a">入口</text><text id="b">入口</text></svg>'
  const human = base.replace('入口', '北门')
  const remote = '<svg><text id="b">入口</text><text id="c">入口</text></svg>'
  expect(mergeGlxSource('map.svg', base, human, remote)).toBeUndefined()
  const plan = planGlxSourceMerge('map.svg', base, human, remote)
  expect(plan.conflicts).toHaveLength(1)
  expect(mergedDocumentSource(plan)).toBe(human)
  plan.conflicts[0]!.resolution = plan.conflicts[0]!.remote
  expect(mergedDocumentSource(plan)).toBe(remote)
})
