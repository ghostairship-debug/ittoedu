import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { Component } from 'grapesjs'
import { createHtmlGrapesProjection } from '../../src/renderer/documentFiles/html/htmlGrapesProjection'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { inspectHtmlSource, flattenHtmlSourceNodes } from '../../src/shared/html/htmlSourceStructure'
import type { HtmlSourceEditCommand } from '../../src/shared/html/sourceEditCommands'

it('retains existing GJS models for a canonical local style and text update', () => {
  const container = document.createElement('div'); document.body.append(container)
  const commits: HtmlSourceEditCommand[] = []
  const projection = createHtmlGrapesProjection(container, { select() {}, async commit(command) { commits.push(command) } })
  const source = '<main><p id="a">A</p><script>window.keep=1</script><p id="b">B</p></main>'
  try {
    projection.project(source)
    const byId = (id: string) => {
      const collect = (model: Component | undefined): Component[] => model
        ? [model, ...model.components().models.flatMap(child => collect(child))] : []
      return collect(projection.editor.getWrapper()).find(model => model.getAttributes().id === id)!
    }
    const a = byId('a'), b = byId('b')
    const next = source.replace('<p id="a">A</p>', '<p id="a" style="color:red">Longer text</p>')
    projection.project(next, undefined, inspectHtmlSource(next))
    expect(byId('a')).toBe(a)
    expect(byId('b')).toBe(b)
    expect(a.getStyle().color).toBe('red')
    expect(a.components().at(0).get('content')).toBe('Longer text')
    expect(commits).toHaveLength(0)
    expect(projection.editor.UndoManager.getStack().length).toBe(0)
  } finally { projection.dispose(); container.remove() }
})

it('projects real GJS move and style into local source commands without add/remove or replay writes', async () => {
  const container = document.createElement('div'); document.body.append(container)
  const source = '<html><head><style>p{margin:4px}</style></head><body><main><p id="a">same</p><script>window.keep=1</script><p id="b">same</p></main></body></html>'
  let current = source
  const commands: HtmlSourceEditCommand[] = []
  const projection = createHtmlGrapesProjection(container, { select() {}, async commit(command) {
    commands.push(command)
    const result = applyHtmlSourceEdit(current, command)
    expect(result.ok).toBe(true)
    if (result.ok) current = result.source
  } })
  try {
    projection.project(source)
    expect(commands).toHaveLength(0)
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    const a = nodes.find(node => node.attributes.id === 'a')!, main = nodes.find(node => node.name === 'main')!
    projection.move(a.key, main.key, 2)
    await Promise.resolve()
    expect(commands).toHaveLength(1)
    expect(commands[0].type).toBe('move')
    expect(current).toContain('<script>window.keep=1</script><p id="b">same</p><p id="a">same</p>')
    projection.project(current)
    const b = flattenHtmlSourceNodes(inspectHtmlSource(current).roots).find(node => node.attributes.id === 'b')!
    projection.style(b.key, { color: 'red' })
    await Promise.resolve()
    expect(commands).toHaveLength(2)
    expect(current).toContain('<p id="b" style="color: red;">same</p>')
    projection.project(source) // canonical undo, then redo/ACK, are projection only
    projection.project(current)
    expect(commands).toHaveLength(2)
    expect(projection.editor.UndoManager.getStack().length).toBe(0)
  } finally { projection.dispose(); container.remove() }
})

it('moves the right garden card above the left after changing shared rules and inline padding', async () => {
  let source = readFileSync('tests/fixtures/html-source-edit/two-column.html', 'utf8')
  const container = document.createElement('div'); document.body.append(container)
  const commands: HtmlSourceEditCommand[] = []
  const commit = async (command: HtmlSourceEditCommand) => {
    commands.push(command)
    const result = applyHtmlSourceEdit(source, command)
    if (!result.ok) throw new Error(result.message)
    source = result.source
  }
  const projection = createHtmlGrapesProjection(container, { select() {}, commit })
  const garden = () => flattenHtmlSourceNodes(inspectHtmlSource(source).roots).find(node => node.attributes.id === 'garden')!
  const right = () => garden().children.find(node => node.attributes.id === 'right')!
  try {
    projection.project(source)
    for (const [selector, patch] of [['main', { 'grid-template-columns': '2fr 1fr' }], ['.card', { background: '#fff8e6' }]] as const) {
      const rule = inspectHtmlSource(source).rules.find(rule => rule.selector === selector)!
      await commit({ type: 'stylesheet', target: rule.address, patch })
      projection.project(source)
    }
    projection.select(right().key)
    expect(projection.style(right().key, { padding: '32px' })).toBe(true)
    await Promise.resolve()
    expect(right().attributes.style).toContain('padding: 32px')
    projection.project(source)
    projection.select(right().key)
    expect(projection.move(right().key, garden().key, 0)).toBe(true)
    await Promise.resolve()
    expect(commands.map(command => command.type)).toEqual(['stylesheet', 'stylesheet', 'style', 'move'])
    expect(garden().children.map(node => node.attributes.id)).toEqual(['right', 'left'])
    expect(right().attributes.style).toContain('padding: 32px')
  } finally { projection.dispose(); container.remove() }
})

it('remaps a style-then-move gesture within one exact source batch', () => {
  const source = '<main><p id="a">A</p><p id="b">B</p></main>'
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
  const a = nodes.find(node => node.attributes.id === 'a')!, main = nodes.find(node => node.name === 'main')!
  expect(applyHtmlSourceEdit(source, { type: 'batch', commands: [
    { type: 'style', target: a.address!, patch: { width: '140px' } },
    { type: 'move', target: a.address!, parent: main.address!, index: 1 },
  ] })).toMatchObject({ ok: true, source: '<main><p id="b">B</p><p id="a" style="width: 140px;">A</p></main>' })
})

it('moves a root sibling in ordinary fragment HTML without introducing document wrappers', async () => {
  const container = document.createElement('div'); document.body.append(container)
  let source = '<p id="a">A</p><p id="b">B</p>'
  let transactions = 0
  const projection = createHtmlGrapesProjection(container, { select() {}, async commit(command) {
    transactions++
    const result = applyHtmlSourceEdit(source, command)
    if (!result.ok) throw new Error(result.message)
    source = result.source
  } })
  try {
    projection.project(source)
    const nodes = flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    projection.move(nodes.find(node => node.attributes.id === 'a')!.key, nodes.find(node => node.name === 'body')!.key, 1)
    await Promise.resolve()
    expect(source).toBe('<p id="b">B</p><p id="a">A</p>')
    expect(transactions).toBe(1)
  } finally { projection.dispose(); container.remove() }
})
