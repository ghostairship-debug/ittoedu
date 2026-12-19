import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import ExcelJS from 'exceljs'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { calculateXlsxTrialSeriesOffThread } from '../../src/main/workbench/office/officeContentWorker'
import { OfficePackage } from '../../src/main/workbench/office/officePackage'
import { inspectXlsx } from '../../src/main/workbench/office/xlsxContent'
import { XlsxChartSourceTabs, useXlsxChartSources } from '../../src/renderer/documentFiles/html/useXlsxChartSources'
import ExcelTrialAttachment from '../../src/renderer/workbench/ExcelTrialAttachment'
import { officeFocus } from '../../src/renderer/workbench/officeFocus'
import type { XlsxTrialSelection } from '../../src/shared/workbench/xlsxTrialSeries'

afterEach(() => { cleanup(); officeFocus.setOpenFiles([], null); vi.unstubAllGlobals() })

it('puts the workbook alarm in the draft and interactive attachment without turning it into a goal', async () => {
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet('记录')
  sheet.addRows([
    ['Team', '人数', 'Errors', null, null, null, null, 'Team', { formula: 'IF(I2>=$G$2,"ALARM","OK")', result: 'OK' }],
    ['Alpha', 10, 1, null, null, '上限', .2, 'Alpha', { formula: 'SUM(C2:C2)/SUM(B2:B2)', result: .1 }],
  ])
  sheet.getCell('C2').dataValidation = { type: 'whole', operator: 'between', formulae: [0, 4] }
  sheet.getCell('I2').numFmt = '0%'
  const bytes = new Uint8Array(await book.xlsx.writeBuffer())
  const inspection = inspectXlsx(new OfficePackage(bytes))
  const path = 'C:/试算/记录.xlsx'
  const officeSnapshot = { bytes, inspection, draftDirty: false, history: { undoDepth: 0, redoDepth: 0, entries: [] },
    binding: { path, fileVersion: 'test', bindingVersion: 1 } }
  vi.stubGlobal('desktopAPI', { xlsxTrialSeries: (selection: XlsxTrialSelection) => calculateXlsxTrialSeriesOffThread(bytes, selection) })
  officeFocus.setOpenFiles([{ path, format: 'xlsx' }], path)
  officeFocus.updateLocation(path, { sheet: sheet.name, range: 'H1:I2' })
  let draft = '', html = ''
  function Dialog() {
    const excel = useXlsxChartSources(), range = excel.sources[0]
    return <ExcelTrialAttachment excel={excel} range={range} choices={excel.trials(range.id)}
      insert={text => { draft = text }} actions={{
        canAdd: true, canReference: false, addRegion: vi.fn(), addImageResult: vi.fn(),
        addFiles: vi.fn(), referenceWorkspace: vi.fn(), referenceEntries: vi.fn(),
        async addHtmlResource(name, source, ready) { html = source; ready(name) },
      }} />
  }
  render(<XlsxChartSourceTabs value={[{ id: 'wb', name: '记录.xlsx', kind: 'spreadsheet', path, dirty: false, lesson: null, officeSnapshot }]}>
    <Dialog />
  </XlsxChartSourceTabs>)
  fireEvent.click(screen.getByRole('button', { name: '放入消息' }))
  await waitFor(() => expect(draft || screen.queryByRole('alert')?.textContent).toBeTruthy(), { timeout: 20000 })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(draft).toContain('1\tOK\t1/10\t10%')
  expect(draft).toContain('2\tALARM\t2/10\t20%')
  const dom = new JSDOM(html, { runScripts: 'dangerously' })
  try {
    const doc = dom.window.document, slider = doc.querySelector<HTMLInputElement>('#trial-slider')!
    const visible = () => Array.from(doc.querySelectorAll('.summary span:not([hidden]), #trial-result'), el => el.textContent).join(' ')
    expect(doc.querySelector('#trial-result')?.textContent).toBe('OK')
    const below = visible()
    slider.value = '2'
    slider.dispatchEvent(new dom.window.Event('input'))
    expect(doc.querySelector('#trial-result')?.textContent).toBe('ALARM')
    expect([below, visible(), draft, doc.querySelector('#trial-label')?.textContent].join('\n'))
      .not.toMatch(/达标|达到.*要求|人数|\d\s*人/)
  } finally { dom.window.close() }
}, 30000)
