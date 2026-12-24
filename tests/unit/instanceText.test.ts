// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { observeInlineText, observedTextField, observedTextSchema, observedTextSetup } from '../../src/shared/html/observedText'
import { applyProgramDataEdit, inspectProgramDataRows } from '../../src/shared/html/programDataRows'

const page = `<!doctype html><section id="daily"></section><section id="starred"></section>
<script>
const tasks = [{ code: 'A', name: '发货' }, { code: 'B', name: '发货' }]
const other = [{ code: 'A', name: '临时' }]
function paint(where, values) {
  const panel = document.querySelector(where)
  panel.replaceChildren()
  for (const task of values) {
    const row = document.createElement('div'), label = document.createElement('b')
    row.dataset.code = task.code
    label.textContent = task.name
    row.append(label)
    panel.append(row)
  }
}
paint('#daily', tasks)
paint('#starred', [tasks[0]])
</script>`

function open(html: string, editor = false) {
  const source = editor ? '<script>' + observedTextSetup + '</script>' + observeInlineText(html) : html
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  const labels = () => Array.from(window.document.querySelectorAll('b'), b => b.textContent)
  const selection = (selector = '#daily b') => {
    const node = window.document.querySelector(selector)!.firstChild!
    return observedTextSchema.parse(window.__guolingText.lookup(node))
  }
  return { window, labels, selection }
}

it('edits one view of a shared row and keeps the local text editable after reordering and cold open', () => {
  const initial = open(page, true)
  const hit = initial.selection()
  expect(hit).toMatchObject({ shared: true, host: 'daily', item: 'A', attribute: 'code' })
  const field = observedTextField(page, hit, '发货')!
  const changed = field.replace('下午</script>')
  expect(changed).toContain("code: 'A', name: '发货'")
  expect(changed).not.toContain('__guolingText')
  const cold = open(changed)
  expect(cold.labels()).toEqual(['下午</script>', '发货', '发货'])
  cold.window.eval("paint('#daily', tasks.reverse())")
  expect(cold.labels()).toEqual(['发货', '下午</script>', '发货'])
  cold.window.eval("paint('#daily', other)")
  expect(cold.labels()).toEqual(['临时', '发货'])
  const again = open(changed, true)
  const revised = observedTextField(changed, again.selection(), '下午</script>')!.replace('明天再发')
  expect(open(revised).labels()).toEqual(['明天再发', '发货', '发货'])
  const group = inspectProgramDataRows(revised).find(g => g.name === 'tasks')!
  const edited = applyProgramDataEdit(revised, { kind: 'field', group: group.key,
    id: group.rows[0].id, key: 'name', value: '已发货' })!
  expect(open(edited).labels()).toEqual(['明天再发', '发货', '已发货'])
})

it('does not infer the local writer from a repeated caption, key or borrowed host', () => {
  const duplicate = page.replace("code: 'B'", "code: 'A'")
  const bad = open(duplicate, true).selection()
  expect(bad.shared).toBe(true)
  expect(observedTextField(duplicate, bad, '发货')).toBeUndefined()
  const moved = open(page, true)
  moved.window.eval("document.body.append(document.querySelector('#daily b'))")
  expect(observedTextField(page, moved.selection('body > b'), '发货')).toBeUndefined()
})

it('does not introduce a reference before the source collection is initialized', () => {
  const early = page.replace('const tasks', "paint('#daily', [{ code: 'A', name: '准备' }])\nconst tasks")
  const hit = open(early, true).selection()
  expect(hit.shared).toBe(true)
  expect(observedTextField(early, hit, '发货')).toBeUndefined()
})

it('keeps repeated executions of a single assignment in one row on the shared-record path', () => {
  const repeated = page.replace('label.textContent = task.name\n    row.append(label)', `
    for (const tag of ['b', 'i']) {
      const label = document.createElement(tag)
      label.textContent = task.name
      row.append(label)
    }`)
  const hit = open(repeated, true).selection()
  expect(hit.shared).toBe(true)
  expect(observedTextField(repeated, hit, '发货')).toBeUndefined()
  const group = inspectProgramDataRows(repeated).find(g => g.name === 'tasks')!
  const shared = applyProgramDataEdit(repeated, { kind: 'field', group: group.key,
    id: group.rows[0].id, key: 'name', value: '已发货' })!
  const result = open(shared)
  expect(result.labels()).toEqual(['已发货', '发货', '已发货'])
  expect(result.window.document.querySelector('#daily i')!.textContent).toBe('已发货')
})

it('edits just one of two independent assignments in the same row', () => {
  const separate = page.replace('row.append(label)', `const other = document.createElement('i')
    other.textContent = task.name
    row.append(label, other)`)
  const hit = open(separate, true).selection()
  const next = observedTextField(separate, hit, '发货')!.replace('临时')
  const result = open(next)
  expect(result.labels()).toEqual(['临时', '发货', '发货'])
  expect(result.window.document.querySelector('#daily i')!.textContent).toBe('发货')
})

it('keeps a hidden sibling with the same key outside the local edit', () => {
  const collision = page.replace("code: 'B', name: '发货'", "code: 'A', name: '备货'")
    .replace("paint('#daily', tasks)", "paint('#daily', [tasks[0]])")
  const initial = open(collision, true)
  expect(initial.labels()).toEqual(['发货', '发货'])
  const hit = initial.selection()
  expect(observedTextField(collision, hit, '发货')).toBeUndefined()
  initial.window.eval("paint('#daily', [tasks[1]])")
  expect(initial.labels()).toEqual(['备货', '发货'])
})
