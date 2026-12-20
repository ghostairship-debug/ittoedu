import { z } from 'zod'
import type { WorkbookProgram } from '../../shared/contracts/component-platform/project'
import { splitWorkbookAddress } from '../../shared/workbench/workbookRuntime'
import { scalar } from '../../shared/workbench/xlsxCreation'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'

const sheet = z.looseObject({ name: z.string(), originalName: z.string().optional(), cells: z.record(z.string(), z.unknown()) })
const data = sheet.extend({ additional: z.array(sheet).optional() })

function unpack(text: string) {
  const parsed = data.safeParse(JSON.parse(text))
  if (!parsed.success) throw new Error('请使用取出的网页数据，并保留工作表名称和 cells 读数。')
  const { additional = [], ...first } = parsed.data
  const sheets = new Map<string, typeof first>()
  for (const item of [first, ...additional]) {
    const name = item.originalName ?? item.name
    if (sheets.has(name)) throw new Error('数据文件中工作表名称重复，请核对「' + name + '」。')
    sheets.set(name, item)
  }
  return sheets
}

export type WorkbookCopyCell = {
  sheet: string; cell: string; label: string
  base: unknown; current: unknown; value: z.infer<typeof scalar>; conflict: boolean
}

/** Resolve only declared reads. An exported address belongs to the program,
 * not necessarily to the current row or sheet in the author's workbook. */
export function compareWorkbookData(link: WorkbookProgram, sheets: Worksheet[], base: string | undefined, incoming: string) {
  // Without a delivered baseline, current readings only identify differences.
  // No returned value is preselected, even when it has a single destination.
  const previous = unpack(base ?? link.values), revised = unpack(incoming)
  const changes: WorkbookCopyCell[] = [], skipped: string[] = []
  const sources = new Map<string, Map<string, { sheet: string; cell: string }>>()
  for (const ref of link.read) {
    const exposed = splitWorkbookAddress(link.aliases?.[ref] ?? ref, link.sheetAlias ?? link.sheet)
    let refs = sources.get(exposed.sheet)
    if (!refs) sources.set(exposed.sheet, refs = new Map())
    refs.set(exposed.cell, splitWorkbookAddress(ref, link.sheet))
  }
  for (const name of new Set([...previous.keys(), ...revised.keys()])) {
    const old = previous.get(name), next = revised.get(name)
    if (!old || !next) { skipped.push(name + ' · 工作表增删或改名'); continue }
    const { cells, ...meta } = old, { cells: values, ...nextMeta } = next
    if (JSON.stringify(meta) !== JSON.stringify(nextMeta)) skipped.push(name + ' · 试算结果或其他设置')
    for (const key of new Set([...Object.keys(cells), ...Object.keys(values)])) {
      if (cells[key] === values[key]) continue
      const source = sources.get(name)?.get(key), label = name + '!' + key
      const tab = source && sheets.find(item => item.name === source.sheet)
      const value = scalar.safeParse(values[key])
      if (!source || !tab || !Object.hasOwn(cells, key) || !value.success) {
        skipped.push(label + ' · 非当前工作簿的开放读数或格式已变')
        continue
      }
      const entry = tab.cells.find(item => item.cell === source.cell)
      if (entry?.formula != null) { skipped.push(label + ' · 公式结果，保留原式'); continue }
      const current = entry?.value ?? null
      if (current === value.data) continue
      // A cell can be shared by several records. Its neighbours don't tell us who uses it.
      changes.push({ ...source, label: '网页 ' + label + ' → 原表 ' + source.sheet + '!' + source.cell,
        base: base === undefined ? undefined : cells[key], current, value: value.data, conflict: base === undefined || current !== cells[key] })
    }
  }
  return { changes, skipped }
}
