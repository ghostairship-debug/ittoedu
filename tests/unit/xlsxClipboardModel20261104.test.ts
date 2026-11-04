import { describe, expect, it } from 'vitest'
import { createXlsxClipboard, planXlsxClipboardPaste, readXlsxClipboard, settleXlsxClipboardCut, xlsxClipboardVersion, XLSX_CLIPBOARD_MIME, type XlsxClipboardPayload } from '../../src/renderer/documentFiles/office/xlsxClipboardModel'

const binding = { path: 'D:\\fixtures\\budget.xlsx', fileVersion: 'office-draft:session:one', bindingVersion: 4 }
const cells = [[{ value: 12, display: '12.00' }, { value: { formula: 'A1+$B$2+C$3+$D4' }, display: '42.00' }]]
const capture = (mode: 'copy' | 'cut' = 'copy', cutToken = 'local-token') => createXlsxClipboard({ binding, sheet: 'Data', anchor: 'a1', cells, mode, ...(mode === 'cut' ? { cutToken } : {}) })
const target = (cell = 'C5', sheet = 'Data') => ({ binding: { ...binding }, sheet, cell })

describe('XLSX internal clipboard stays bound to the shared native writer', () => {
  it('retains typed raw cells and formulas separately from external display TSV', () => {
    const snapshot = createXlsxClipboard({ binding, sheet: 'Data', anchor: 'b2', cells: [[
      { value: { formula: "'Other sheet'!A1+$B$2+C$3+$D4" }, display: '42.00' },
      { value: '=literal text', display: '=literal text' }, { value: '00123', display: '00123' },
      { value: false, display: 'FALSE' }, { value: null, display: '' },
    ]] })
    expect(XLSX_CLIPBOARD_MIME).toBe('application/x-guoling-xlsx-cells+json')
    expect(snapshot.payload.source.anchor).toBe('B2')
    expect(snapshot.payload.cells[0].map(cell => cell.value)).toEqual([{ formula: "'Other sheet'!A1+$B$2+C$3+$D4" }, '=literal text', '00123', false, null])
    expect(snapshot.text).toBe('42.00\t=literal text\t00123\tFALSE\t')
    expect(snapshot.pendingCut).toBeNull()
    expect(readXlsxClipboard(snapshot.data)).toEqual({ status: 'internal', payload: snapshot.payload })
  })

  it('quotes external TSV without feeding display spelling back into native cells', () => {
    const snapshot = createXlsxClipboard({ binding, sheet: 'Data', anchor: 'A1', cells: [[{ value: 'a\tb', display: 'a\tb' }, { value: 'line\n"two"', display: 'line\n"two"' }]] })
    expect(snapshot.text).toBe('"a\tb"\t"line\n""two"""')
    expect(snapshot.payload.cells[0][1].value).toBe('line\n"two"')
    expect(readXlsxClipboard(undefined)).toEqual({ status: 'external' })
    expect(readXlsxClipboard('')).toEqual({ status: 'external' })
  })

  it('rejects malformed or unsupported custom data instead of silently copying cached values', () => {
    const payload = capture().payload
    const invalid = [
      '{bad json', JSON.stringify({ ...payload, version: 2 }), JSON.stringify({ ...payload, cells: [] }),
      JSON.stringify({ ...payload, cells: [payload.cells[0], [payload.cells[0][0]]] }),
      JSON.stringify({ ...payload, cells: [[{ value: { formula: '' }, display: '' }]] }),
      JSON.stringify({ ...payload, cells: [[{ value: 1, display: '1', styleIndex: 7 }]] }),
      JSON.stringify({ ...payload, mode: 'cut' }), JSON.stringify({ ...payload, cutToken: 'unexpected' }),
      JSON.stringify({ ...payload, source: { ...payload.source, anchor: 'XFE1' } }),
    ]
    for (const data of invalid) expect(readXlsxClipboard(data).status).toBe('invalid')
    expect(() => createXlsxClipboard({ binding, sheet: 'Data', anchor: 'A1', cells: [[{ value: NaN, display: 'NaN' }]] })).toThrow()
  })

  it('bounds both source and target rectangles before proposing any transaction', () => {
    expect(() => createXlsxClipboard({ binding, sheet: 'Data', anchor: 'XFD1048576', cells })).toThrow('边界')
    expect(() => createXlsxClipboard({ binding, sheet: 'Data', anchor: 'A1', cells: Array.from({ length: 20001 }, () => [{ value: null, display: '' }]) })).toThrow('20,000')
    expect(planXlsxClipboardPaste(capture().payload, target('XFD1'))).toMatchObject({ status: 'blocked', code: 'bounds' })
    expect(planXlsxClipboardPaste(capture().payload, target('A0'))).toMatchObject({ status: 'blocked', code: 'bounds' })
  })

  it('emits one source-referenced native intent preserving complete styles rather than lossy patches', () => {
    const payload = capture().payload, plan = planXlsxClipboardPaste(payload, target('d4', 'Other sheet'))
    expect(plan).toEqual({ status: 'transfer', sourceRange: 'A1:B1', targetRange: 'D4:E4', expectedBinding: binding, cutReceipt: null,
      intent: { type: 'rangeTransfer', mode: 'copy', sheet: 'Data', range: 'A1:B1', targetSheet: 'Other sheet', targetCell: 'D4', sourceVersion: binding.fileVersion } })
    expect(plan).not.toHaveProperty('edits')
    expect(plan).not.toHaveProperty('clear')
    expect(payload.cells[0][1].value).toEqual({ formula: 'A1+$B$2+C$3+$D4' })
  })

  it('binds physical owner and every shared draft generation, including an unchanged physical version', () => {
    expect(xlsxClipboardVersion(binding)).toBe(JSON.stringify({ path: binding.path, fileVersion: binding.fileVersion, bindingVersion: binding.bindingVersion }))
    const payload = capture().payload
    for (const next of [{ ...binding, fileVersion: 'office-draft:session:two' }, { ...binding, bindingVersion: 5 }]) {
      expect(planXlsxClipboardPaste(payload, { ...target(), binding: next })).toMatchObject({ status: 'blocked', code: 'stale' })
    }
    expect(planXlsxClipboardPaste(payload, { ...target(), binding: { ...binding, path: 'D:\\fixtures\\another.xlsx' } })).toMatchObject({ status: 'blocked', code: 'other-workbook' })
    const changedFileVersion = { ...payload, source: { ...payload.source, fileVersion: 'another' } }
    expect(planXlsxClipboardPaste(changedFileVersion, target())).toMatchObject({ status: 'blocked', code: 'stale' })
  })

  it('permits overlapping copies while leaving the snapshot unchanged for the native clone-first writer', () => {
    const payload = capture().payload, before = JSON.stringify(payload)
    expect(planXlsxClipboardPaste(payload, target('B1'))).toMatchObject({ status: 'transfer', sourceRange: 'A1:B1', targetRange: 'B1:C1' })
    expect(JSON.stringify(payload)).toBe(before)
  })

  it('accepts cuts only with the exact current locally issued payload', () => {
    const { payload, pendingCut } = capture('cut')
    expect(planXlsxClipboardPaste(payload, target())).toMatchObject({ status: 'blocked', code: 'cut-source' })
    expect(planXlsxClipboardPaste(payload, target(), { ...pendingCut!, token: 'another-token' })).toMatchObject({ status: 'blocked', code: 'cut-source' })
    const forged = JSON.parse(JSON.stringify(payload)) as XlsxClipboardPayload
    forged.cells[0][0].value = 99
    expect(planXlsxClipboardPaste(forged, target(), pendingCut)).toMatchObject({ status: 'blocked', code: 'cut-source' })
    forged.source.anchor = 'J4'
    expect(planXlsxClipboardPaste(forged, target(), pendingCut)).toMatchObject({ status: 'blocked', code: 'cut-source' })
    expect(planXlsxClipboardPaste(payload, target(), pendingCut)).toMatchObject({ status: 'transfer', intent: { mode: 'cut', range: 'A1:B1' }, cutReceipt: pendingCut })
  })

  it('refuses every intersecting same-sheet cut, including case variants and the original position', () => {
    const { payload, pendingCut } = capture('cut')
    for (const cell of ['A1', 'B1']) expect(planXlsxClipboardPaste(payload, target(cell, 'data'), pendingCut)).toMatchObject({ status: 'blocked', code: 'overlap' })
    expect(planXlsxClipboardPaste(payload, target('A2'), pendingCut)).toMatchObject({ status: 'transfer' })
    expect(planXlsxClipboardPaste(payload, target('A1', 'Other sheet'), pendingCut)).toMatchObject({ status: 'transfer' })
  })

  it('consumes a cut only after successful owner acknowledgement and preserves newer pending cuts', () => {
    const first = capture('cut'), plan = planXlsxClipboardPaste(first.payload, target(), first.pendingCut)
    expect(settleXlsxClipboardCut(first.pendingCut, plan, false)).toBe(first.pendingCut)
    expect(settleXlsxClipboardCut(first.pendingCut, plan, true)).toBeNull()
    const second = capture('cut', 'new-token')
    expect(settleXlsxClipboardCut(second.pendingCut, plan, true)).toBe(second.pendingCut)
    const blocked = planXlsxClipboardPaste(first.payload, target('A1'), first.pendingCut)
    expect(settleXlsxClipboardCut(first.pendingCut, blocked, true)).toBe(first.pendingCut)
    expect(settleXlsxClipboardCut(first.pendingCut, planXlsxClipboardPaste(capture().payload, target()), true)).toBe(first.pendingCut)
  })

  it('captures immutable data rather than retaining caller cell or binding references', () => {
    const originalCells = [[{ value: { formula: 'A1+1' }, display: '2' }]], localBinding = { ...binding }
    const captured = createXlsxClipboard({ binding: localBinding, sheet: 'Data', anchor: 'A1', cells: originalCells })
    originalCells[0][0].value.formula = 'A1+999'; localBinding.bindingVersion++
    expect(captured.payload.cells[0][0].value).toEqual({ formula: 'A1+1' })
    const destination = target(), plan = planXlsxClipboardPaste(captured.payload, destination)
    destination.binding.bindingVersion++
    expect(plan.status === 'transfer' && plan.expectedBinding).toEqual(binding)
  })
})
