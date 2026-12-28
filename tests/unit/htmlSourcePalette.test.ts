import { expect, it } from 'vitest'
import { htmlColorDeclarations, inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { htmlSourceEditCommandSchema } from '../../src/shared/html/sourceEditCommands'

it('edits only the chosen colour in its own scope, including duplicate declarations', () => {
  const html = '<style>:root { --ink:#fff; --Ink: #fff; --also:var(--ink); --note:"--ink:#fff;"; }'
    + '@media print { .card { --ink: #eea; --ink: /*#fff*/ #fff /*#fff*/ !important; } }</style>'
  const palette = htmlColorDeclarations(inspectHtmlSource(html).rules)
  expect(palette.map(p => [p.name, p.color, p.scope])).toEqual([
    ['--ink', '#fff', ':root'], ['--Ink', '#fff', ':root'],
    ['--ink', '#eea', '@media print › .card'], ['--ink', '#fff', '@media print › .card'],
  ])
  const command = htmlSourceEditCommandSchema.parse({ type: 'swatch', target: palette[3]!.address, color: '#148ada' })
  const edit = applyHtmlSourceEdit(html, command)
  if (!edit.ok) throw Error(edit.message)
  expect(edit.source).toBe(html.replace(' #fff /*', ' #148ada /*'))
  expect(applyHtmlSourceEdit(edit.source, command)).toMatchObject({ ok: false, reason: 'source-changed' })
})
