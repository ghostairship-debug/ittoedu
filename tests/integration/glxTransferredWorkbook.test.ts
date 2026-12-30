// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { compileDelivery } from '../../src/core/delivery'
import { publicReadings } from '../../src/core/delivery/workbook'
import { projectDelivery } from '../../src/core/v2/glxDeliveryScope'
import type { ProjectData } from '../../src/core/v2/guolingProject'
import { operateGlx } from '../../src/main/workbench/glx/GlxDesktopService'
import { transferGlx } from '../../src/main/workbench/glx/GlxTransfer'
import { applyOfficeContent } from '../../src/main/workbench/office/OfficeContentService'
import { bindingAtPoint } from '../../src/renderer/glx/GlxBindingsHtml'
import { figureDefaults, figurePlacement } from '../../src/renderer/glx/glxDataFigure'
import type { EditorHit } from '../../src/renderer/glx/glxSourceEditing'
import { closeTestDocuments } from '../helpers/closeTestDocuments'
import { glxOfficeSession, workbook } from '../helpers/glxOfficeSession'

vi.mock('electron', () => ({ app: { isPackaged: false }, dialog: {} }))

const sheet = 'Scores', path = 'scores.xlsx'
const trial = { id: 'test', path, sheet, input: 'B2', outputs: ['C2'], minimum: 1, maximum: 9 }
const scope = (h: Awaited<ReturnType<typeof glxOfficeSession>>) =>
  ({ documentId: h.documentId, epoch: h.epoch, baseRevision: h.session.revision })
const book = async (value: number, result: number) => (await applyOfficeContent(undefined, {
  operation: 'create', format: 'xlsx', sheets: [{ name: sheet, rows: [
    ['Name', 'Points', 'Result'], ['A', value, result], ['B', 4, 12],
  ] }],
})).bytes
async function play(project: ProjectData, programPath: string) {
  const { html } = await compileDelivery(projectDelivery(project, { programPath }), { workbook })
  return new JSDOM(html, { runScripts: 'dangerously' }).window
}

it.each(['cells', 'trial'])('keeps each page on its own Scores when another sheet is published (%s)', async mode => {
  const other = 'Y.xlsx', local = 'X.xlsx'
  const imported = await applyOfficeContent(undefined, { operation: 'create', format: 'xlsx', sheets: [
    { name: sheet, rows: [['Name', 'Points', 'Result'], ['A', 2, 6]] },
    { name: 'Info', rows: [['Name', 'Points', 'Result'], ['B', 8, 99]] },
  ] })
  const source = await glxOfficeSession({ [other]: imported.bytes, 'index.html': '<main>Imported</main>' }, {
    links: [], ...(mode === 'cells' ? { publicCells: [{ path: other, sheet, cells: ['C2'] }] } : { trials: [{ ...trial, path: other }] }),
  })
  const destination = await glxOfficeSession({ [local]: await book(8, 56), 'index.html': '<main>Recipient</main>' }, {
    links: [], ...(mode === 'trial' && { trials: [{ ...trial, path: local }] }),
  })
  await transferGlx(source.owner, destination.owner, scope(destination), {
    source: { ...scope(source), pageId: 'start', blockIds: [] }, pageId: 'start', pages: ['start'], includeBooks: true,
  })
  await closeTestDocuments(source.host)
  const bindings = destination.snapshot().bindings
  const row = mode === 'cells' ? bindings.publicCells![0] : bindings.trials!.find(item => item.pages)!
  // A separate publication puts Y before X in workbook order, but the new
  // grant on Scores must not displace X's existing reading on the home page.
  const cells = bindings.publicCells ??= []
  cells.push({ path: row.path, sheet: 'Info', cells: ['C2'] })
  if (mode === 'cells') cells.push({ path: local, sheet, cells: ['C2'] })
  delete row.pages
  await operateGlx(destination.host, undefined!, { ...scope(destination), type: 'bindings', bindings })
  if (mode === 'cells') {
    // A manual trial on Y is another use of the transferred Scores sheet.
    // It must not take the recipient's first slot on the home page.
    bindings.trials = [{ ...trial, path: row.path, pages: ['index.html'] }]
    await operateGlx(destination.host, undefined!, { ...scope(destination), type: 'bindings', bindings })
  }
  const saved = await destination.save()
  const copied = saved.deck.pages.find(p => p.id !== 'start')!
  for (const [entry, first, second] of [['index.html', 56, 6], [copied.path, 6, 56]] as const) {
    const page = await play(saved, entry)
    try {
      const value = (order: number) => {
        const view = page.workbook.sheet(sheet, order)
        return mode === 'cells' ? view.cell('C2') : view.trial({ B2: 3 }).C2
      }
      expect([value(0), value(1)]).toEqual([first, second])
      if (mode === 'cells' && entry === 'index.html') expect(page.workbook.sheet(sheet, 1).trial({ B2: 3 }).C2).toBe(6)
      expect(page.workbook.sheet('Info').cell('C2')).toBe(99)
      expect(publicReadings(saved, entry).find(view => view.name === sheet && view.occurrence === 0)?.path)
        .toBe(entry === 'index.html' ? local : row.path)
    } finally { page.close() }
  }
}, 45000)

it('keeps a transferred trial and its reverse lookup on the sorted copy when the recipient publishes the same sheet', async () => {
  const source = await glxOfficeSession({ [path]: await book(2, 6) })
  const chart = figurePlacement(source.snapshot(), 'start', undefined, path, sheet,
    { ...figureDefaults([['B2', 'C2']], false), trial: true }, trial)
  await operateGlx(source.host, undefined!, { ...scope(source), type: 'sources', changes: chart.sources, operations: chart.operations })
  await source.edit(path, [{ type: 'sortRange', sheet, range: 'A1:C3', column: 2, direction: 'desc', header: true }])

  const destination = await glxOfficeSession({
    [path]: await book(8, 56),
    'index.html': '<output></output><script>document.querySelector("output").textContent=workbook.sheet("Scores").cell("C2")</script>',
  }, { links: [], publicCells: [{ path, sheet, cells: ['B2', 'C2'] }], trials: [trial] })
  await transferGlx(source.owner, destination.owner, scope(destination), {
    source: { ...scope(source), pageId: 'start', blockIds: chart.ids }, pageId: 'start', includeBooks: true,
  })
  await closeTestDocuments(source.host)
  const copy = Object.keys(destination.snapshot().files).find(key => key.endsWith('/' + path))!
  await destination.edit(copy, [{ sheet, cell: 'B3', value: 3 }, { sheet, cell: 'C3', value: { formula: 'B3*3' } }])
  // Expanding the imported chart to all pages must not change the recipient's
  // existing sheet("Scores") script or redirect the chart back to that book.
  const bindings = destination.snapshot().bindings
  for (const row of [...bindings.publicCells!, ...bindings.trials!]) if (row.path === copy) delete row.pages
  await operateGlx(destination.host, undefined!, { ...scope(destination), type: 'bindings', bindings })
  const saved = await destination.save()
  const programPath = saved.canvas.blocks[0].path
  const hit = { readingIds: ['reading-B2'], path: [] } as unknown as EditorHit
  expect(bindingAtPoint(saved, programPath, hit)).toMatchObject({ sourcePath: copy, sheet, range: 'B3' })

  const page = await play(saved, programPath)
  try {
    const doc = page.document
    const slider = doc.querySelector('input')!
    const readings = () => [doc.querySelector('.chart-tools span')?.textContent, doc.querySelector('#reading-C2')?.textContent]
    expect(readings()).toEqual(['B3 = 3', 'C3 9'])
    slider.value = '6'
    slider.dispatchEvent(new page.Event('input'))
    expect(readings()).toEqual(['B3 = 6', 'C3 18'])
    doc.querySelector('button')!.click()
    expect(readings()).toEqual(['B3 = 3', 'C3 9'])
  } finally { page.close() }
  const original = await play(saved, 'index.html')
  try { expect(original.document.querySelector('output')?.textContent).toBe('56') }
  finally { original.close() }
}, 45000)

it('preserves a trial-only reader through two page transfers without exposing the reported cells', async () => {
  const source = await glxOfficeSession({
    [path]: await book(2, 6),
    'index.html': `<output></output><script>
      const sheet = workbook.sheet("Scores")
      document.querySelector("output").textContent = sheet.trial({ B2: 3 }).C2
    </script>`,
  }, { links: [], trials: [trial] })
  let current = source, pageId = 'start'
  for (const result of [56, 81]) {
    const next = await glxOfficeSession({ [path]: await book(8, result), 'index.html': '<main>Recipient</main>' }, {
      links: [], publicCells: result === 56 ? [] : [{ path, sheet, cells: ['C2'] }], trials: [trial],
    })
    await transferGlx(current.owner, next.owner, scope(next), {
      source: { ...scope(current), pageId, blockIds: [] }, pageId: 'start', pages: [pageId], includeBooks: true,
    })
    await closeTestDocuments(current.host)
    const bindings = next.snapshot().bindings
    for (const transferred of bindings.trials!.filter(t => t.pages)) {
      if (result === 56) transferred.pages!.push('index.html')
      else delete transferred.pages
    }
    await operateGlx(next.host, undefined!, { ...scope(next), type: 'bindings', bindings })
    const saved = await next.save()
    const copied = saved.deck.pages.find(p => p.id !== 'start')!
    const page = await play(saved, copied.path)
    try {
      expect(page.document.querySelector('output')?.textContent).toBe('6')
      expect(() => page.workbook.sheet(sheet).cell('C2')).toThrow('未开放单元格')
    } finally { page.close() }
    const recipient = await play(saved, 'index.html')
    try { expect(recipient.workbook.sheet(sheet).trial({ B2: 3 }).C2).toBe(result) }
    finally { recipient.close() }
    current = next
    pageId = copied.id
  }
}, 45000)
