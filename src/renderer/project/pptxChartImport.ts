import { openPptxPackage, pptxReject, pptxRelationshipId, xmlAll, xmlChildren, xmlFirst, type PptxPackage } from './pptxPackage'

const child = (node: Element | undefined, name: string) => node && xmlChildren(node).find(value => value.localName === name)
const val = (node: Element | undefined) => node?.getAttribute('val') ?? undefined
const reject = (message: string): never => pptxReject('图表', message)

/** Read stored cell values only; never execute formulas, macros or external links. */
function workbookReader(pkg: PptxPackage, chart: Document, chartPath: string) {
  const externalData = xmlFirst(chart, 'externalData')
  if (!externalData) return undefined
  const relationship = pkg.relationships(chartPath).find(entry => entry.id === pptxRelationshipId(externalData))
  if (!relationship || relationship.external || !relationship.type.endsWith('/package') || !pkg.files[relationship.target]) return reject('内嵌工作簿关系缺失或指向外部，请核对原始数据')
  const book = openPptxPackage(pkg.files[relationship.target], 'xl/workbook.xml')
  const workbook = book.xml('xl/workbook.xml')
  const strings = book.files['xl/sharedStrings.xml'] ? xmlAll(book.xml('xl/sharedStrings.xml'), 'si').map(si => xmlAll(si, 't').map(t => t.textContent ?? '').join('')) : []
  const sheets = new Map<string, Map<string, string>>()
  const column = (name: string) => [...name].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0)
  const address = (letters: string, row: number) => `${column(letters)}:${row}`
  return (formula: string): string[] => {
    const match = /^(?:'((?:[^']|'')+)'|([^'!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(formula)
    if (!match || /[\[\]]/.test(match[1] ?? match[2])) return reject('图表数据引用不是受支持的单一工作表范围')
    const name = (match[1] ?? match[2]).replace(/''/g, "'")
    let cells = sheets.get(name)
    if (!cells) {
      const sheet = xmlAll(workbook, 'sheet').find(entry => entry.getAttribute('name') === name)
      const relation = sheet && book.relationships('xl/workbook.xml').find(entry => entry.id === pptxRelationshipId(sheet))
      if (!relation || relation.external || !relation.type.endsWith('/worksheet')) return reject('图表引用的内嵌工作表不存在')
      cells = new Map()
      for (const cell of xmlAll(book.xml(relation.target), 'c')) {
        const ref = /^([A-Z]+)(\d+)$/.exec(cell.getAttribute('r') ?? '')
        if (!ref) return reject('工作表单元格地址无效')
        const type = cell.getAttribute('t')
        const raw = child(cell, 'v')?.textContent
        const value = type === 'inlineStr' ? xmlAll(cell, 't').map(t => t.textContent ?? '').join('')
          : type === 's' && raw !== undefined && raw !== null && /^\d+$/.test(raw) ? strings[Number(raw)]
          : !type || type === 'n' || type === 'str' ? raw : undefined
        if (value !== undefined && value !== null) {
          const key = address(ref[1], Number(ref[2]))
          if (cells.has(key)) return reject('工作表包含重复的单元格地址')
          cells.set(key, value)
        }
      }
      sheets.set(name, cells)
    }
    const x1 = column(match[3]), y1 = Number(match[4]), x2 = column(match[5] ?? match[3]), y2 = Number(match[6] ?? match[4])
    if (x1 < 1 || y1 < 1 || x2 < x1 || y2 < y1 || x1 !== x2 && y1 !== y2 || x2 > 16384 || y2 > 1048576) return reject('图表范围必须为工作表内的连续行或列')
    const result: string[] = []
    for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
      const value = cells.get(`${x}:${y}`)
      if (value === undefined || value === '') return reject('内嵌工作簿的数据缺失，未猜测空白值')
      result.push(value)
    }
    return result
  }
}

function cachedValues(cache: Element | undefined, pointParent = cache): string[] | undefined {
  if (!cache) return undefined
  const count = Number(val(child(cache, 'ptCount')))
  if (!Number.isInteger(count) || count < 1) return reject('图表缓存点数无效')
  const points = xmlChildren(pointParent!).filter(point => point.localName === 'pt')
  if (points.length !== count) return reject('图表缓存不完整，未猜测缺失值')
  const result: string[] = new Array(count)
  for (const point of points) {
    const index = Number(point.getAttribute('idx'))
    const value = child(point, 'v')?.textContent
    if (!Number.isInteger(index) || index < 0 || index >= count || result[index] !== undefined || !value) return reject('图表缓存包含重复、越界或缺失数据')
    result[index] = value
  }
  return result
}

function chartValues(node: Element | undefined, numeric: boolean, read?: (formula: string) => string[]): string[] | number[] {
  if (!node) return reject('图表缺少类别或数值')
  const reference = child(node, numeric ? 'numRef' : 'strRef') ?? child(node, 'numRef') ?? child(node, 'multiLvlStrRef')
  const multi = child(reference, 'multiLvlStrCache'), levels = multi && xmlChildren(multi).filter(entry => entry.localName === 'lvl')
  if (levels && levels.length !== 1) return reject('暂不支持多层类别')
  const cache = multi ? cachedValues(multi, levels![0]) : cachedValues(reference ? child(reference, 'strCache') ?? child(reference, 'numCache') : child(node, 'strLit') ?? child(node, 'numLit'))
  const formula = reference && child(reference, 'f')?.textContent
  const cells = read && formula ? read(formula) : undefined
  const normalize = (values: string[]) => values.map(value => {
    if (!numeric) return value
    if (!value.trim() || !Number.isFinite(Number(value))) return reject('图表包含不可表达的数值')
    return Number(value)
  })
  if (cache && cells && JSON.stringify(normalize(cache)) !== JSON.stringify(normalize(cells))) return reject('图表缓存与内嵌工作簿冲突，请核对原始数据')
  const values = cells ?? cache
  if (!values) return reject('图表没有完整可用的数据缓存或内嵌工作簿')
  return normalize(values) as string[] | number[]
}

/** Check stored values without rewriting any native chart or its workbook. */
export function inspectPptxChart(object: Element, pkg: PptxPackage, sourcePath: string) {
  const reference = xmlFirst(object, 'chart')
  if (!reference) return
  const relation = pkg.relationships(sourcePath).find(entry => entry.id === pptxRelationshipId(reference))
  if (!relation || relation.external || !relation.type.endsWith('/chart')) return reject('图表关系无效')
  const chart = pkg.xml(relation.target)
  const read = workbookReader(pkg, chart, relation.target)
  for (const series of xmlAll(chart, 'ser')) {
    for (const key of ['cat', 'val', 'xVal', 'yVal']) {
      const node = child(series, key)
      if (node && !child(node, 'multiLvlStrRef')) chartValues(node, key !== 'cat' || !!child(node, 'numRef'), read)
    }
  }
}
