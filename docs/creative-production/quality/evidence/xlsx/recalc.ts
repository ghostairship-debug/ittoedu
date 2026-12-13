// 在仓库根目录用 tsx 运行。三份样本只读，写入、序列化、重开均在内存中完成。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OfficePackage, NS } from '../../../../../src/main/workbench/office/officePackage'
import { inspectXlsx, recalculateXlsx } from '../../../../../src/main/workbench/office/xlsxContent'
import { applyXlsxEdits } from '../../../../../src/main/workbench/office/xlsxProductivity'

async function trial(file: string, sheet: string, input: number, addresses: string[]) {
  const book = new OfficePackage(readFileSync(join('docs/creative-production/quality/evidence/xlsx', file)))
  const setting = book.xml(book.main()).getElementsByTagNameNS(NS.sheet, 'calcPr')[0]?.getAttribute('iterate')
  await applyXlsxEdits(book, [{ sheet, cell: 'C5', value: input }])
  const { calculation, diagnostics } = await recalculateXlsx(book)
  const result = inspectXlsx(new OfficePackage(book.save())).sheets.find(item => item.name === sheet)!
  return {
    file, sheet, input, iterate: setting, status: calculation.status, diagnostics,
    validations: result.dataValidations, charts: result.charts?.map(chart => ({ sources: chart.sources, warnings: chart.warnings })),
    cells: result.cells.filter(item => addresses.includes(item.cell)).map(({ cell, value, formula, display, numberFormat }) =>
      ({ cell, value, formula, display, numberFormat })),
  }
}

async function main() {
  const rain = ['C5', 'F5', 'H5', 'E6', 'H14']
  const records = [
    await trial('E.xlsx', '单次浇灌试算', 8, rain),
    await trial('雨水花园.xlsx', '单次浇灌试算', 8, rain),
    await trial('fog-edit.xlsx', '调度桌', 123, ['C5', 'H5', 'C8', 'G8', 'B14', 'C14']),
  ]
  console.log(JSON.stringify(records, null, 2))
}
void main()
