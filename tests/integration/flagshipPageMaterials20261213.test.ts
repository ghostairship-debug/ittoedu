// @vitest-environment node
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { readInlinePageDraftInput } from '../../src/main/workbench/projectFiles/readWorkflowSource'
import { htmlGlxFixture } from '../helpers/htmlGlxFixture'

it('keeps every page editable through GLX cold open when a presentation names a missing asset directory', async () => {
  const f = await htmlGlxFixture('<p>Other file</p>')
  const script = [
    '# 来电', '~~~html', '<p style="background-image:url(雾港.png)">夜班来电</p>', '~~~',
    '# 核稿', '~~~html', '<p>核对班次</p>', '~~~',
    '# 更正', '~~~html', '<img src="缺图.png"><p>保留更正</p>', '~~~',
  ].join('\n')
  await writeFile(f.file('雾港.png'), await readFile('tests/fixtures/g20M17/local-media.png'))
  await writeFile(f.file('呈现.md'), script)
  const manuscript = { pagesFrom: '呈现.md', assetBase: '未建立的目录' }
  const capture = await f.resolve(manuscript)
  expect(capture.sourceDiagnostics).toEqual(expect.arrayContaining([
    expect.stringMatching(/index\.html.*未建立的目录.*雾港\.png.*assetBase/),
    expect.stringMatching(/page-3\.html.*未建立的目录.*缺图\.png/),
  ]))
  const draft = await f.workflow(manuscript)
  const edit = await f.edit(draft.documentId)
  expect(await edit('file.patch', { path: 'page-3.html', oldText: '保留更正', newText: '手工更正' }))
    .toMatchObject({ kind: 'read', data: { status: 'applied' } })
  await unlink(f.file('雾港.png'))
  const project = await f.reopen(draft.documentId)
  expect(project.deck.pages.map(page => page.title)).toEqual(['来电', '核稿', '更正'])
  expect(Object.keys(project.files).sort()).toEqual(['index.html', 'page-2.html', 'page-3.html'])
  for (const [index, text] of ['夜班来电', '核对班次', '手工更正'].entries())
    expect(project.files[project.deck.pages[index].path]).toContain(text)
  expect(project.files['page-3.html']).toContain('缺图.png')
})

it('does not substitute a bound SVG or a lesson-store original.png for an unresolved image', async () => {
  const f = await htmlGlxFixture('<p>Other file</p>')
  const svg = f.file('雾港.svg'), original = f.file('materials/lesson-1/original.png')
  await mkdir(f.file('materials/lesson-1'), { recursive: true })
  await writeFile(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="8"/>')
  await writeFile(original, await readFile('tests/fixtures/g20M17/local-media.png'))
  const read = (content: string, assetBase = '误写的目录') =>
    readInlinePageDraftInput({ content, assetBase, fileAccess: { permission: 'workspace', workspaceRoot: f.workspace,
      boundPaths: { doc: svg, 'material:0': svg, 'material:1': original } } })
  expect((await read('<p>只有正文</p>')).diagnostics).toEqual([])
  const html = '<img src="雾港.svg"><img src="original.png">'
  const draft = await read(html)
  expect(draft.siblingFiles?.size).toBe(0)
  for (const reference of ['雾港.svg', 'original.png']) expect(draft.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'missing-relative-resource', reference, repairable: true }))
  expect([...(await read(html, '.')).siblingFiles!.keys()]).toEqual(['雾港.svg'])
  await expect(read(html, '../越界目录')).rejects.toThrow(/授权工作空间外/)
})
