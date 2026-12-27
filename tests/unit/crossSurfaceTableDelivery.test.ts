// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { renderTextOriginal } from '../../src/core/delivery/html'
import { changeFlowTableStructure as change } from '../../src/core/tools/flowTableContentOperations'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { descendants, NS, OfficePackage } from '../../src/main/workbench/office/officePackage'
import { documentBlockSchema, plainDocumentText, type DocumentTable } from '../../src/shared/document/content'
import { blockHtml } from '../../src/shared/document/html'
import { programSession } from '../helpers/glxProgramSession'
import { launchTestChromium } from '../helpers/launchTestChromium'
import { htmlTable, readTable, tableSource } from '../helpers/markdownTable'

const context = { assets: {}, packageName: (id: string) => id }

function rectangle() {
  const source = htmlTable('<tr><th>甲</th><th>乙</th><th>丙</th></tr>'
    + '<tr><td>😀</td><td><strong>强调</strong></td><td>右上</td></tr>'
    + '<tr><td>下方</td><td>末格</td><td>右中</td></tr>'
    + '<tr><td>左下</td><td>中下</td><td>右下</td></tr>')
  const rowIds = source.rows.slice(0, 2).map(row => row.id)
  const columnIds = source.columns.slice(0, 2).map(column => column.id)
  const region = { rowIds, columnIds }
  return { source, region, merged: change(source, { kind: 'merge', region }) }
}

function cell(table: DocumentTable, row: number, column: number) {
  return table.rows[row].cells[table.columns[column].id]
}

it('merges rich Markdown body cells in reading order, protects the rectangle and splits from a covered cell', () => {
  const { source, merged, region } = rectangle()
  const saved = readTable(tableSource(merged))
  expect(saved.merges).toEqual([region])
  expect(plainDocumentText(cell(saved, 0, 0))).toBe('😀\n强调\n下方\n末格')
  expect(cell(saved, 0, 0).inlines).toContainEqual({ type: 'text', text: '强调', style: { bold: true } })
  expect(plainDocumentText(cell(source, 1, 1))).toBe('末格')
  const [first, second] = region.rowIds
  const [left, right] = region.columnIds
  expect(() => change(saved, { kind: 'delete-row', id: first })).toThrow(/合并/)
  expect(() => change(saved, { kind: 'insert-column', afterId: left })).toThrow(/合并/)
  expect(() => change(saved, { kind: 'move-row', id: second, direction: 1 })).toThrow(/合并/)
  const split = change(saved, { kind: 'split', rowId: second, columnId: right })
  expect(split.merges).toEqual([])
  expect(cell(split, 0, 0)).toEqual(cell(saved, 0, 0))
  expect(cell(split, 1, 1).inlines).toEqual([])
  expect(plainDocumentText(cell(split, 1, 2))).toBe('右中')
})

it('rejects overlapping, dangling, noncontiguous or reordered merge identities and hidden cell text', () => {
  const { source, region, merged } = rectangle()
  expect(documentBlockSchema.safeParse(merged).success).toBe(true)
  for (const merges of [
    [region, region], [{ ...region, rowIds: ['missing'] }],
    [{ ...region, rowIds: [region.rowIds[0], source.rows[2].id] }],
    [{ ...region, columnIds: [...region.columnIds].reverse() }], [{ ...region, extra: true }],
  ]) expect(documentBlockSchema.safeParse({ ...merged, merges }).success).toBe(false)
  expect(documentBlockSchema.safeParse({ ...source, merges: [region] }).success).toBe(false)
  expect(documentBlockSchema.safeParse({ ...merged, rows: [merged.rows[0], merged.rows[0]] }).success).toBe(false)
})

it('keeps the caption and styled text with the column when inserting rows and moving columns', () => {
  const source = htmlTable('<caption>可编辑表格</caption><tr><th>甲</th><th>乙</th></tr>'
    + '<tr><td><strong>强调</strong>文字</td><td>另一列</td></tr>')
  const inserted = change(source, { kind: 'insert-row', beforeId: source.rows[0].id })
  const moved = change(inserted, { kind: 'move-column', id: source.columns[1].id, direction: -1 })
  const saved = readTable(tableSource(moved))
  expect(saved.rows).toHaveLength(2)
  expect(saved.rows[1].id).toBe(source.rows[0].id)
  expect(cell(saved, 1, 1)).toEqual(cell(source, 0, 0))
  expect(cell(saved, 0, 1).inlines).toEqual([])
  expect(source.rows).toHaveLength(1)
  const html = JSDOM.fragment(blockHtml(saved, context))
  expect(html.querySelector('caption')?.textContent).toBe('可编辑表格')
  expect(Array.from(html.querySelectorAll('th'), th => th.textContent)).toEqual(['乙', '甲'])
  expect(Array.from(html.querySelectorAll('tbody tr:last-child td'), td => td.textContent)).toEqual(['另一列', '强调文字'])
  expect(html.querySelector('strong')?.textContent).toBe('强调')
})

it('projects saved Markdown table objects into the reader without exposing disabled headers or changing the editable original', async () => {
  const { merged } = rectangle()
  merged.columns[0].textAlign = 'right'
  merged.headerEnabled = false
  const source = tableSource(merged)
  const reader = JSDOM.fragment(await renderTextOriginal(source, '活动.md'))
  const anchor = reader.querySelector('td')
  expect(reader.querySelector('pre, th')).toBeNull()
  expect(anchor?.colSpan).toBe(2)
  expect(anchor?.rowSpan).toBe(2)
  expect(anchor?.align).toBe('right')
  expect(anchor?.textContent).toBe('😀强调下方末格')
  expect(anchor?.querySelectorAll('br')).toHaveLength(3)
  expect(readTable(source)).toEqual(merged)
  const author = JSDOM.fragment(blockHtml(merged, context))
  expect(author.querySelector('table')?.dataset.header).toBe('off')
  expect(author.querySelector('th')?.textContent).toBe('甲')
})

it('keeps Markdown code examples, invalid fences and non-table objects in code blocks', async () => {
  const example = tableSource(rectangle().merged)
  const invalid = '```cw-object-v1\n{unfinished}\n```'
  const code = JSON.stringify({ kind: 'flow-block', block: { id: 'demo', type: 'code', code: '示例' }, resources: { assets: [], components: [] } })
  const source = '````markdown\n' + example + '````\n\n' + invalid + '\n\n```cw-object-v1\n' + code + '\n```'
  const reader = JSDOM.fragment(await renderTextOriginal(source, '示例.md'))
  expect(reader.querySelector('table')).toBeNull()
  expect(Array.from(reader.querySelectorAll('pre code'), node => node.textContent?.trimEnd()))
    .toEqual([example.trimEnd(), '{unfinished}', code])
})

function wordTable(bytes: Uint8Array) {
  const pkg = new OfficePackage(bytes)
  return descendants(pkg.xml(pkg.main()), NS.word, 'tbl')[0]
}

it('reopens the embedded DOCX with native spans and rich text, then splits it as an editable Word table', async () => {
  const path = 'files/表格.docx'
  const { bytes } = await applyOfficeContent(undefined, { format: 'docx', operation: 'create', blocks: [
    { type: 'paragraph', text: '可编辑表格' }, { type: 'table', rows: [['甲', '乙'], ['😀', '强调'], ['下方', '末格']] },
  ] })
  const h = await programSession({ 'index.html': '<h1>表格</h1>', [path]: bytes })
  const target = { type: 'tableStructure', table: 0, row: 1, column: 0 } as const
  await h.edit(path, [
    { type: 'textStyle', index: 4, from: 0, to: 2, style: { bold: true } },
    { ...target, action: 'mergeCells', rowCount: 2, columnCount: 2 },
  ])
  const reopened = (await h.save()).files[path]
  if (!(reopened instanceof Uint8Array)) throw new Error('Expected embedded Word original')
  const table = wordTable(reopened)
  const spans = (name: string) => descendants(table, NS.word, name).map(node => node.getAttributeNS(NS.word, 'val'))
  expect(spans('gridSpan')).toEqual(['2', '2'])
  expect(spans('vMerge')).toEqual(['restart', 'continue'])
  const anchor = descendants(table, NS.word, 'tc')[2]
  expect(descendants(anchor, NS.word, 't').map(t => t.textContent)).toEqual(['😀', '强调', '下方', '末格'])
  expect(descendants(anchor, NS.word, 'b')[0].parentNode?.parentNode?.textContent).toBe('强调')
  const split = await applyOfficeContent(reopened, { format: 'docx', operation: 'edit', edits: [
    { ...target, action: 'splitCell' },
  ] })
  const cells = descendants(wordTable(split.bytes), NS.word, 'tc')
  expect(cells).toHaveLength(6)
  expect(cells[2].textContent).toBe('😀强调下方末格')
})

it('edits, undoes and independently duplicates a positioned HTML table and delivers its spans to Chromium', async () => {
  const { merged } = rectangle()
  const path = 'files/table.html', copyPath = 'files/copy.html'
  const html = blockHtml(readTable(tableSource(merged)), context)
  const h = await programSession({ 'index.html': '<h1>表格</h1>', [path]: html })
  const block = { id: 'world', path, pageId: 'start', frame: { x: -25, y: 100, w: 360, h: 220, z: 1 } }
  const revision = h.session.revision
  await h.host.tools.beginRun({ runId: 'reader', actor: 'agent', documents: [{ documentId: h.documentId, writable: [] }] })
  try {
    expect(await h.host.tools.execute('reader', 'place', {
      name: 'project.edit', input: { operationId: 'place-table', expectedRevision: revision, operations: [{ op: 'block.place', block }] },
    })).toMatchObject({ kind: 'error' })
    expect(h.owner.read()).toMatchObject({ revision, undoDepth: 0 })
    expect(h.snapshot().canvas.blocks).toEqual([])
  } finally {
    await h.host.tools.stop('reader')
  }
  expect(await h.project([{ op: 'block.place', block }])).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  const { version } = await h.file('read', { path })
  await h.file('patch', { path, oldText: '右上', newText: '世界表格新内容', expectedVersion: version })
  expect((await h.history('undo')).files[path]).toBe(html)
  const revised = html.replace('右上', '世界表格新内容')
  expect((await h.history('redo')).files[path]).toBe(revised)
  expect(await h.raw('write', { path, mode: 'replace', content: html, expectedVersion: version }))
    .toMatchObject({ kind: 'error', code: 'version-conflict' })

  expect(await h.project([
    { op: 'block.duplicate', blockId: block.id, newBlockId: 'copy', copyPath },
    { op: 'block.move', blockId: 'copy', x: 420, y: 100 },
  ])).toMatchObject({ kind: 'read', data: { status: 'applied' } })
  await h.author(copyPath, '世界表格新内容', '独立副本')
  const saved = await h.save()
  expect(saved.canvas.blocks).toMatchObject([block, { id: 'copy', path: copyPath, frame: { x: 420, y: 100 } }])
  expect(saved.files[path]).toBe(revised)
  expect(saved.files[copyPath]).toBe(html.replace('右上', '独立副本'))

  const browser = await launchTestChromium()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(6000)
    await page.setContent((await compileDelivery(saved)).html)
    for (const [id, expected] of [['world', '世界表格新内容'], ['copy', '独立副本']]) {
      const table = page.frameLocator('[data-block="' + id + '"] iframe').locator('table')
      await table.waitFor({ state: 'visible' })
      expect(await table.locator('th').allTextContents()).toEqual(['甲', '乙', '丙'])
      expect(await table.locator('td').count()).toBe(6)
      const anchor = table.locator('td[rowspan="2"][colspan="2"]')
      expect(await anchor.locator('strong').innerText()).toBe('强调')
      expect(await anchor.innerText()).toBe('😀\n强调\n下方\n末格')
      expect(await table.locator('td').nth(1).innerText()).toBe(expected)
    }
  } finally {
    await browser.close()
  }
}, 30000)
