// @vitest-environment node
import path from 'node:path'
import { expect, it } from 'vitest'
import { projectAuthorGuide, projectParts, splitProjectBatch } from '../../src/main/workbench/execution/productionProject'

const root = path.resolve('work space')
it('keeps file order, spaces in a path, indentation and literal multiline content', () => {
  const css = '  .name {\r\n    white-space: pre;\r\n  }\r\n'
  const html = '\n<p>“<<<more>>>”</p>\n'
  const output = '<<<file src/中文 样式.css>>>\r\n' + css + '\r\n<<<file index.html>>>\n' + html
  expect(splitProjectBatch(output)).toEqual({ body: output, more: false })
  expect(projectParts(output, root, false, 'show.html')).toEqual([
    { to: 'src/中文 样式.css', body: css }, { to: 'index.html', body: html },
  ])
  expect(projectAuthorGuide(false, 'index.html', 'show.html')).toContain('show.html')
})

it('passes patches and new files through one edit and continues only on an explicit trailer', () => {
  const edits = [{ old: 'a\n  b', text: 'c' }, { old: 'd', text: '' }]
  const batch = '<<<patch ./src\\a.js>>>\n' + JSON.stringify(edits) + '\n<<<file src/b.js>>>\nexport const x = 1'
  const out = splitProjectBatch(batch + '\r\n<<<more>>>\r\n')
  expect(out).toEqual({ body: batch, more: true })
  expect(projectParts(out.body, root, true)).toEqual([
    { to: 'src/a.js', body: edits }, { to: 'src/b.js', body: 'export const x = 1' },
  ])
  expect(projectAuthorGuide(true, 'viewer.html')).toContain('<<<patch')
})

it.each(['../other.js', '/data.js', 'C:\\data.js', '.\\src/../index.html', './show.html', 'src\\a.js'])(
  'rejects escapes, generated destinations or duplicate targets before handing over any part (%s)', name => {
    expect(() => projectParts('<<<file src/a.js>>>\na\n<<<file ' + name + '>>>\nb', root, true, 'show.html')).toThrow()
  })

it('never converts invalid or unintended patches into files', () => {
  const patch = '<<<patch a.js>>>\n[{"old":"x","text":"y"}]'
  expect(() => projectParts(patch, root, false)).toThrow()
  expect(() => projectParts('<<<patch a.js>>>\n[{}]', root, true)).toThrow()
  expect(() => projectParts('done', root, true)).toThrow()
  expect(() => projectParts('<<<file a.js>>>\n', root, true)).toThrow()
})
