import { expect, it } from 'vitest'
import { mergeGlxSource, planGlxSourceMerge } from '../../src/shared/html/v2/mergeGlxSource'
import { mergedDocumentSource } from '../../src/shared/document/sourceMerge'

it.each([
  ['<text fill="rgb(255,0,0)">Sales</text>', 'rgb(255,0,0)', 'rgb(0,0,0)', 'rgb(255,0,255)'],
  ['<text fill="#aabbcc">Sales</text>', '#aabbcc', '#ddbbcc', '#aabbee'],
  ['<path stroke="#ff0000"/>', '#ff0000', '#bb0000', '#ff00aa'],
  ['<text style="fill:#aabbcc;stroke:#334455">Sales</text>', '#aabbcc', '#ddbbcc', '#aabbee'],
  ['<style>.sales{fill:rgb(var(--r),30,40)}</style>', 'rgb(var(--r),30,40)', 'rgb(var(--r),31,40)', 'rgb(var(--r),30,42)'],
])('keeps a single SVG paint intact and allows either choice in %s', (mark, paint, first, second) => {
  const base = '<svg><g aria-label="Recent">' + mark + '</g><text>May</text></svg>'
  for (const [mine, incoming] of [[first, second], [second, first]]) {
    const local = base.replace(paint, mine), remote = base.replace(paint, incoming).replace('May', 'June')
    expect(mergeGlxSource('map.svg', base, local, remote)).toBeUndefined()
    const plan = planGlxSourceMerge('map.svg', base, local, remote)
    expect(plan.conflicts).toMatchObject([{ base: paint, local: mine, remote: incoming }])
    expect(mergedDocumentSource(plan)).toBe(local.replace('May', 'June'))
    plan.conflicts[0]!.resolution = incoming
    expect(mergedDocumentSource(plan)).toBe(remote)
  }
})

it('combines separate paints and coordinates on the same and different SVG objects', () => {
  const base = '<svg><rect x="12" fill="#aabbcc" stroke="#ff0000"/><text fill="#aabbcc">Sales</text></svg>'
  const local = base.replace('#aabbcc', '#ddbbcc')
  const remote = base.replace('12', '25').replace('#ff0000', '#005599').replace('#aabbcc">', '#aabbee">')
  expect(mergeGlxSource('map.svg', base, local, remote)).toBe(remote.replace('#aabbcc', '#ddbbcc'))
})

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

it.each(['data-key', 'data-id', 'data-item="station" data-key'])('keeps an edited caption with its %s when both coordinates change', key => {
  const svg = (first: string, x: number, second: string, y: number) =>
    `<svg><text ${key}="${first}" x="${x}">Entry</text><text ${key}="${second}" x="${y}">Entry</text></svg>`
  const base = svg('north', 12, 'west', 54), moved = svg('west', 14, 'north', 52)
  const edit = base.replace('Entry', 'North')
  const expected = moved.replace('52">Entry', '52">North')
  expect(mergeGlxSource('map.svg', base, edit, moved)).toBe(expected)
  expect(mergeGlxSource('map.svg', base, moved, edit)).toBe(expected)
})

it.each(['aria-label', 'aria-labelledby', 'title'])('keeps identical captions with the SVG group named by its %s across a move and transform change', key => {
  const group = (name: string, x: number, text = 'Entry') => {
    const label = key === 'title' ? `><title>${name}</title>` : ` ${key}="${name}">`
    return `<g transform="translate(${x} 20)"${label}<text>${text}</text></g>`
  }
  const base = `<svg>${group('North', 10)}${group('West', 50)}</svg>`
  const edit = base.replace('Entry', 'North gate')
  const moved = `<svg>${group('West', 12)}${group('North', 54)}</svg>`
  const expected = `<svg>${group('West', 12)}${group('North', 54, 'North gate')}</svg>`
  expect(mergeGlxSource('map.svg', base, edit, moved)).toBe(expected)
  expect(mergeGlxSource('map.svg', base, moved, edit)).toBe(expected)
})

it('retains the local draft for review when SVG group titles and accessible labels point to different groups', () => {
  const group = (name: string, title: string, x: number) =>
    `<g aria-label="${name}" transform="translate(${x} 20)"><title>${title}</title><text>Entry</text></g>`
  const base = `<svg>${group('North', 'A', 10)}${group('West', 'B', 50)}</svg>`
  const moved = `<svg>${group('West', 'A', 12)}${group('North', 'B', 54)}</svg>`
  const edit = base.replace('Entry', 'North gate')
  const plan = planGlxSourceMerge('map.svg', base, edit, moved)
  expect(plan.conflicts).toHaveLength(1)
  expect(mergedDocumentSource(plan)).toBe(edit)
})

it('allows a group rename alongside an independent edit to a caption', () => {
  const base = '<svg><g aria-label="North"><text>Entry</text></g></svg>'
  const edit = base.replace('Entry', 'Door')
  expect(mergeGlxSource('map.svg', base, edit, base.replace('North', 'South'))).toBe(edit.replace('North', 'South'))
})

it('falls back to the original tag when a business attribute is shared by both labels', () => {
  const a = '<text data-item="station" x="12">Entry</text>', b = a.replace('12', '54')
  const base = '<svg>' + a + b + '</svg>', moved = '<svg>' + b + a + '</svg>'
  const edit = base.replace('Entry', 'North'), expected = moved.replace('12">Entry', '12">North')
  expect(mergeGlxSource('map.svg', base, edit, moved)).toBe(expected)
  expect(mergeGlxSource('map.svg', base, moved, edit)).toBe(expected)
})

it('asks when a key follows the display slot and another follows the original record', () => {
  const svg = (first: string, second: string) =>
    `<svg><text data-item="first" data-key="${first}">Entry</text><text data-item="second" data-key="${second}">Entry</text></svg>`
  const base = svg('north', 'west'), moved = svg('west', 'north'), edit = base.replace('Entry', 'North')
  expect(mergeGlxSource('map.svg', base, edit, moved)).toBeUndefined()
  expect(mergeGlxSource('map.svg', base, moved, edit)).toBeUndefined()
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
  ['<text fill="red" x="12">Home</text><text x="54">School</text>',
    '<text fill="red" x="12">Street</text><text fill="red" x="18">Home</text>'],
  ['<text fill="red" x="12">Home</text><text x="54">Home</text>',
    '<text fill="red" x="12">Street</text><text x="54">Home</text><text x="55">Shop</text>'],
  ['<g><title>North</title><path id="n"/><text fill="red">Entry</text></g><g><title>West</title><path id="w"/></g>',
    '<g><title>North</title><path id="n"/></g><g><title>West</title><path id="w"/><text fill="red">Entry</text></g>'],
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
