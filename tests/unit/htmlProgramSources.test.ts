import { expect, it } from 'vitest'
import { programTextField } from '../../src/renderer/documentFiles/html/htmlProgramSources'
import { editProgramStructure } from '../../src/shared/html/programStructure'

const source = `const rows = [
    { id: "r", title: "入场", note: "休息" },
    { id: "s", title: "休息", note: "休息" }
  ]
  let cursor = 0
  function draw() {
    const item = rows[cursor]
    document.getElementById("name").textContent = item.title
    document.getElementById("note").textContent = item.note
  }
  function advance() { cursor = (cursor + 1) % rows.length; draw() }
  draw()`
const html = '<main><h2>休息</h2><h2 id="name"></h2><p id="note"></p></main>'
const report = (index: number) => ({ rawText: '休息', domPath: [{ name: 'html', index: 0 },
  { name: 'body', index: 1 }, { name: 'main', index: 0 }, { name: index === 2 ? 'p' : 'h2', index }] })

it('binds a hit to the assigned field in the right file, never just the visible words', () => {
  const file = { path: 'route.js', text: source }
  const target = programTextField(html, [file], report(1))
  expect(target).toEqual({ file, id: 's', key: 'title' })
  expect(programTextField(html, [file], report(0))).toBeUndefined()
  expect(programTextField(html, [file], report(2))).toBeUndefined()
  expect(programTextField(html, [file, { ...file, path: 'other.js' }], report(1))).toBeUndefined()
  const edited = editProgramStructure(target!.file.text, { kind: 'field', id: target!.id, key: target!.key, value: '茶歇' }, 'module')
  expect(edited).toBe(source.replace('title: "休息"', 'title: "茶歇"'))
})

it('uses the same address after a reorder of an inline program', () => {
  const before = html + '<script>' + source + '</script>'
  const after = editProgramStructure(before, { kind: 'order', ids: ['s', 'r'] })!
  expect(programTextField(after, [], report(1))).toMatchObject({ file: { path: '' }, id: 's', key: 'title' })
})
