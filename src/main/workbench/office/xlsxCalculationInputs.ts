import { XMLSerializer } from '@xmldom/xmldom'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { inspectPartRelationships } from './officeNativeDependencies'
import { sheets, xlsxFilterState } from './xlsxContent'

const serializer = new XMLSerializer()

/** Compare calculation inputs, excluding styles and cached formula results. */
export function xlsxCalculationInputs(pkg: OfficePackage): string {
  const main = pkg.main(), workbook = pkg.xml(main).documentElement
  const relevantWorkbookNodes = ['definedNames', 'externalReferences', 'workbookPr'].flatMap(name =>
    children(workbook, NS.sheet, name).map(node => serializer.serializeToString(node)))
  const calculation = children(workbook, NS.sheet, 'calcPr')[0]
  const calculationSettings = calculation ? Object.fromEntries(['fullPrecision', 'iterate', 'iterateCount', 'iterateDelta']
    .filter(name => calculation.hasAttribute(name)).map(name => [name, calculation.getAttribute(name)])) : {}
  const displayPrecision = ['0', 'false', 'off'].includes(calculationSettings.fullPrecision ?? '')
  const stylePart = displayPrecision ? [...pkg.relationships(main).values()].find(part => part.endsWith('/styles.xml')) : undefined
  const precisionStyles = stylePart && pkg.parts[stylePart] ? serializer.serializeToString(pkg.xml(stylePart)) : ''
  const strings = [...pkg.relationships(main).values()].find(part => part.endsWith('/sharedStrings.xml'))
  const shared = strings && pkg.parts[strings] ? serializer.serializeToString(pkg.xml(strings)) : ''
  const allSheets = sheets(pkg)
  // External-link and table definitions can change the meaning of formulas even
  // when no cell XML changes. Follow their internal relationships as well.
  const pending = [main, ...allSheets.map(sheet => sheet.part)].flatMap(owner => inspectPartRelationships(pkg, owner)
    .filter(relation => relation.part && /\/(externalLink|table)$/.test(relation.type)).map(relation => relation.part!))
  const visited = new Set<string>(), dependencies: Array<[string, string]> = []
  for (const part of pending) {
    if (visited.has(part) || !pkg.parts[part]) continue
    visited.add(part)
    const value = /\.(xml|rels)$/i.test(part) ? serializer.serializeToString(pkg.xml(part)) : pkg.partVersion(part)
    dependencies.push([part, value])
    for (const relation of inspectPartRelationships(pkg, part)) if (relation.part) pending.push(relation.part)
  }
  const grid = allSheets.map(sheet => ({ name: sheet.name, part: sheet.part, id: sheet.sheetId,
    hiddenRows: descendants(sheet.xml, NS.sheet, 'row').filter(row => ['1', 'true', 'on'].includes(row.getAttribute('hidden') ?? '')).map(row => row.getAttribute('r')),
    filter: children(sheet.xml.documentElement, NS.sheet, 'autoFilter').map(node => serializer.serializeToString(node)),
    filteredRows: xlsxFilterState(sheet).state?.getAttribute('filteredRows'),
    cells: descendants(sheet.xml, NS.sheet, 'c').flatMap(cell => {
      const formula = children(cell, NS.sheet, 'f')[0]
      const values = formula ? [formula] : [...children(cell, NS.sheet, 'v'), ...children(cell, NS.sheet, 'is')]
      return values.length ? [{ ref: cell.getAttribute('r'), type: formula ? '' : cell.getAttribute('t'),
        ...(displayPrecision ? { style: cell.getAttribute('s') } : {}),
        values: values.map(node => serializer.serializeToString(node)) }] : []
    }) }))
  return JSON.stringify({ relevantWorkbookNodes, calculationSettings, precisionStyles, shared, dependencies, grid })
}
