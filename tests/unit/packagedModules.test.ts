// @vitest-environment node
import { expect, it } from 'vitest'
import { packageHtmlModules } from '../../src/main/workbench/htmlImport/packagedModules'
import { extractHtmlResources } from '../../src/core/htmlImport/extractHtmlResources'
import { preparePortableHtml } from '../../src/main/workbench/htmlImport/preparePortableHtml'
import { inspectHtmlSource } from '../../src/shared/html/htmlSourceStructure'
import { applyHtmlSourceEdit } from '../../src/shared/html/htmlSourceEdits'
import { csvCells } from '../../src/shared/html/csvCellSource'

it('edits one snapshot cell through the existing data command and leaves ordinary script text literal', async () => {
  const source = '<script type="text/csv" id="csv-data-0">id,note\n01,&lt;</script>'
    + '<script type="module">import text from "./雨.csv?raw"; document.title = text</script>'
  const html = await packageHtmlModules(source, async () => 'id,note\r\n007,"a,b"\r\n009,A & B\r\n')
  const tables = inspectHtmlSource(html).data
  expect(tables.map(item => [item.name, item.csv?.escaped])).toEqual([['csv-data-0', false], ['雨.csv', true]])
  const edit = applyHtmlSourceEdit(html, { type: 'data', target: tables[1]!.address, path: [1, 1], value: '<保留>, &lt;' })
  if (!edit.ok) throw Error(edit.message)
  expect(edit.source).toBe(html.replace('"a,b"', '"&lt;保留>, &amp;lt;"'))
  const table = inspectHtmlSource(edit.source).data[1]!
  expect(csvCells(String(table.value), table.csv!.escaped)[1]).toEqual(['007', '<保留>, &lt;'])
})

it('replaces a chosen table without changing its reader, neighbouring snapshot or the selected line convention', async () => {
  const page = '<script type="module">import a from "./stars.csv?raw"; import b from "./planets.csv?raw"</script>'
  const source = await packageHtmlModules(page, async file => file === 'stars.csv' ? 'id,name\r\n1,Sol' : 'id,planet\n3,Earth')
  const original = inspectHtmlSource(source).data[0]!
  const replace = applyHtmlSourceEdit(source, { type: 'data', target: original.address, path: [],
    value: 'id,name\r\n009,"<star>, </script> &amp;"' })
  if (!replace.ok) throw Error(replace.message)
  expect(replace.source).toBe(source.replace('1,Sol', '009,"&lt;star>, &lt;/script> &amp;amp;"'))
  const plain = '<script type="text/csv">a,b</script>'
  const target = inspectHtmlSource(plain).data[0]!.address
  expect(applyHtmlSourceEdit(plain, { type: 'data', target, path: [], value: 'A,&amp;' }))
    .toMatchObject({ ok: true, source: '<script type="text/csv">A,&amp;</script>' })
  expect(applyHtmlSourceEdit(plain, { type: 'data', target, path: [], value: 'a,</script>' })).toMatchObject({ ok: false })
})

it('keeps data as text and resolves only explicit local table snapshots in the current page', async () => {
  const read: string[] = []
  const data = '\ufeffname,value\r\n手改,</template><script>\r\n'
  const table = async (file: string) => { read.push(file); return data }
  const raw = '<script type="module">import text from "./来信.csv?raw"</script>'
  const html = '<head><meta charset="utf-8"></head><body id="csv-data-0">' + raw + raw + '</body>'
  const shipped = await packageHtmlModules(html, table)
  expect(read).toEqual(['来信.csv'])
  expect(shipped).toContain('<script type="text/csv" id="csv-data-1">\ufeffname,value\n手改,&lt;/template>&lt;script>\n</script></head>')
  const closure = extractHtmlResources({ html: shipped, siblingFiles: new Map(), portableData: true })
  expect(closure.csvImports).toBeUndefined()
  expect(closure.diagnostics).toEqual([])
  for (const page of ['<base href="https://example.test/">' + raw, '<template>' + raw + '</template>',
    raw.replace('来信', '%2e%2e/来信'), raw.replace('来信', 'C:%5c来信'), raw.replace('来信', '/来信'),
    raw.replace('?raw', ''), '<script type="importmap">{"imports":{"./":"./old/"}}</script>' + raw,
    '<script type="importmap">{"imports":{"./来信.csv?raw":"./old.js"}}</script>' + raw])
    expect(await packageHtmlModules(page, table)).toBe(page)
  expect(read).toEqual(['来信.csv'])
  const mapped = '<script type="importmap">{"imports":{"other":"./helper.js"}}</script>' + raw
  expect(await packageHtmlModules(mapped, table)).toContain('id="csv-data-0"')
})

it('carries an explicit text notice beside its data without interpreting the notice as a spreadsheet', async () => {
  const page = '<script type="module">import rows from "./shows.csv?raw";import notice from "./LICENSE.txt?raw";</script>'
  const html = await packageHtmlModules(page, async file => file === 'LICENSE.txt' ? 'A & B\r\n</script> &lt;' : 'id\n12')
  const [table, notice] = inspectHtmlSource(html).data
  expect(table).toMatchObject({ name: 'shows.csv', csv: { escaped: true } })
  expect(notice).toMatchObject({ name: 'LICENSE.txt', plain: true, csv: { escaped: true, crlf: true },
    value: 'A &amp; B\n&lt;/script> &amp;lt;' })
  expect(html).toContain(page)
  const siblingFiles = new Map<string, Uint8Array>()
  const closure = extractHtmlResources({ html, siblingFiles, portableData: true })
  const bytes = await preparePortableHtml({ filename: 'offline.html', text: html, closure: { ...closure, siblingFiles } }, [], { readerProfile: 'uncompressed' })
  const offline = new TextDecoder().decode(bytes)
  expect(offline).toContain('A &amp; B')
  expect(offline).toContain('shows.csv?raw')
  expect(offline).toContain('LICENSE.txt?raw')
})

it('keeps an embedded snapshot usable alongside an actual sibling script in the exported page', async () => {
  const page = '<script type="module">import rows from "./rows.csv?raw";import { header } from "./helper.js";document.title = header + rows</script>'
  const html = await packageHtmlModules(page, async () => 'id\n17')
  const siblingFiles = new Map([['helper.js', new TextEncoder().encode('export const header = "报告"')]])
  const closure = extractHtmlResources({ html, siblingFiles, portableData: true })
  const bytes = await preparePortableHtml({ filename: 'offline.html', text: html, closure: { ...closure, siblingFiles } }, [], { readerProfile: 'uncompressed' })
  const result = new TextDecoder().decode(bytes)
  expect(result).toContain('报告')
  expect(result).toContain('rows.csv?raw')
  expect(result).toContain('id\n17')
})
