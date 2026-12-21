/** Only the A1 coordinate is case-insensitive. Keep the spelling of worksheet names. */
export function splitWorkbookAddress(ref: string, primary: string) {
  const boundary = ref.lastIndexOf('!')
  const name = boundary < 0 ? primary : ref.slice(0, boundary).trim()
  const sheet = boundary >= 0 && name.startsWith("'") && name.endsWith("'")
    ? name.slice(1, -1).replaceAll("''", "'") : name
  return { sheet, cell: ref.slice(boundary + 1).trim().replaceAll('$', '').toUpperCase() }
}

export function workbookAddress(sheet: string, cell: string, primary?: string) {
  if (sheet === primary) return cell
  const name = /[\s,，、!']/.test(sheet) ? "'" + sheet.replaceAll("'", "''") + "'" : sheet
  return name + '!' + cell
}

export function normalizeWorkbookAddress(ref: string, primary: string) {
  const { sheet, cell } = splitWorkbookAddress(ref, primary)
  return workbookAddress(sheet, cell, primary)
}

export function describeWorkbookCells({ sheet, read }: { sheet: string; read: string[] }) {
  const groups = new Map<string, string[]>()
  for (const ref of read) {
    const address = splitWorkbookAddress(ref, sheet)
    const cells = groups.get(address.sheet) ?? []
    cells.push(address.cell)
    groups.set(address.sheet, cells)
  }
  return [...groups].map(([name, cells]) => workbookAddress(name, cells.join('、'))).join('，')
}
