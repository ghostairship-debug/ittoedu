import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { unzipSync } from 'fflate'
import { workbookCopyEdits } from '../../../core/office/linkage/workbookRowIdentity'
import type { OfficeCandidateContent, OfficeCandidatePlan } from '../../../shared/workbench/officeCandidate'
import type { OfficeCardTarget } from '../../../shared/workbench/fileContext'
import type { PptxObjectPathStep } from '../../../shared/workbench/officeObjectEdit'
import { children, descendants, NS, OfficePackage } from './officePackage'
import { inspectPartRelationships, validateOfficePackageChanges } from './officeNativeDependencies'
import { editXlsx, inspectXlsx, recalculateXlsx, sheets } from './xlsxContent'
import { xlsxSelectionContains, xlsxSelectionRectangles } from '../../../shared/workbench/xlsxSelection'
import type { OfficeContentResult } from '../../../shared/workbench/officeFiles'
import { assertXlsxValidationChanges } from './xlsxRuleEngine'
import { xlsxCalculationInputs } from './xlsxCalculationInputs'

const typeNs = 'http://schemas.openxmlformats.org/package/2006/content-types'
const equal = (a: Uint8Array | undefined, b: Uint8Array | undefined) => a === b || !!a && !!b
  && a.length === b.length && a.every((value, index) => value === b[index])
const changed = (before: OfficePackage, after: OfficePackage) => [...new Set([...Object.keys(before.parts), ...Object.keys(after.parts)])]
  .filter(part => !equal(before.parts[part], after.parts[part]))
const fail = (message: string): never => { throw new Error('Office 候选未接受：' + message + '；原件与当前草稿未修改。') }

function canonical(node: Node): unknown {
  if (node.nodeType !== 1) return [node.nodeType, node.nodeValue]
  const element = node as Element
  const attributes = Array.from(element.attributes).filter(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/')
    .map(attr => [attr.namespaceURI ?? '', attr.localName ?? attr.name, attr.value])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return [element.namespaceURI, element.localName, attributes, Array.from(element.childNodes).map(canonical)]
}
const signature = (node: Node) => JSON.stringify(canonical(node))

function verifyZip(bytes: Uint8Array): void {
  const names = new Set<string>()
  unzipSync(bytes, { filter: file => {
    const name = file.name, key = name.toLowerCase()
    if (!name || name.includes('\\') || name.startsWith('/') || name.split('/').some(segment => segment === '.' || segment === '..')
      || /[:?#\u0000]/.test(name) || names.has(key)) fail('ZIP 部件路径无效或重复：' + name)
    names.add(key)
    return false
  } })
}

function contentTypes(pkg: OfficePackage): Map<string, string> {
  const root = pkg.xml('[Content_Types].xml').documentElement
  if (root.namespaceURI !== typeNs || root.localName !== 'Types') fail('内容类型目录无效')
  const defaults = new Map<string, string>(), overrides = new Map<string, string>()
  for (const node of children(root, typeNs, '*')) {
    if (!['Default', 'Override'].includes(node.localName)) continue
    const isDefault = node.localName === 'Default', map = isDefault ? defaults : overrides
    const key = isDefault ? (node.getAttribute('Extension') ?? '').toLowerCase() : (node.getAttribute('PartName') ?? '').replace(/^\//, '')
    const value = node.getAttribute('ContentType') ?? ''
    if (!key || !value || map.has(key)) fail('内容类型缺失或重复：' + key)
    map.set(key, value)
  }
  const result = new Map<string, string>()
  for (const part of Object.keys(pkg.parts)) {
    if (part === '[Content_Types].xml' || part.endsWith('/')) continue
    const value = overrides.get(part) ?? defaults.get(part.endsWith('.rels') ? 'rels' : path.posix.extname(part).slice(1).toLowerCase())
    if (!value) fail('部件缺少内容类型：' + part)
    result.set(part, value!)
  }
  for (const part of overrides.keys()) if (!pkg.parts[part]) fail('内容类型指向不存在的部件：' + part)
  return result
}

function at(root: Element, steps: readonly PptxObjectPathStep[], location: string): Element {
  let node = root
  const resolved = [root.nodeName]
  for (const [stepIndex, step] of steps.entries()) {
    const [prefix, name] = step.name.includes(':') ? step.name.split(':') : ['', step.name]
    const namespace = prefix ? node.lookupNamespaceURI(prefix!) ?? ({ w: NS.word, x: NS.sheet, p: NS.slide, a: NS.drawing, r: NS.officeRelationship } as Record<string, string>)[prefix!]
      : node.namespaceURI
    const next = children(node, namespace ?? '', name!).at(step.index)
    if (!next) {
      const direct = new Map<string, number>()
      for (const child of Array.from(node.childNodes)) if (child.nodeType === 1)
        direct.set(child.nodeName, (direct.get(child.nodeName) ?? 0) + 1)
      const names = ([...direct].slice(0, 12).map(([name, count]) => `${name} (${count})`).join('、') || '无元素子级').slice(0, 1000)
      const parent = resolved.join('/'), parentLabel = parent.length > 2000 ? '…/' + parent.slice(-2000) : parent
      fail(`无法证明 XML 修改范围：${step.name.slice(0, 256)}[${step.index}]；${location.slice(0, 512)}，step[${stepIndex}]。`
        + `已解析父路径 /${parentLabel}；实际直接子级及数量：${names}${direct.size > 12 ? '…' : ''}。`
        + (node === root && name === root.localName && namespace === root.namespaceURI
          ? '路径相对于部件根，请从根的直接子级开始，不要重复根元素名称。' : '每一步只匹配直接子级。')
        + '请根据office.inspect的当前XML纠正paths后重试同一ready候选，不要扩大修改范围。')
    }
    node = next!
    resolved.push(`${step.name}[${step.index}]`)
  }
  return node
}

function masked(root: Element, targets: readonly Element[], contentsOnly = false): string {
  const selected = new Set(targets)
  const walk = (node: Node): unknown => {
    if (node.nodeType !== 1) return canonical(node)
    if (selected.has(node as Element)) return contentsOnly ? canonical(node.cloneNode(false)) : ['OfficeCandidateTarget']
    const own = canonical(node) as unknown[]
    return [...own.slice(0, 3), Array.from(node.childNodes).map(walk)]
  }
  return JSON.stringify(walk(root))
}

function assertXmlRanges(before: OfficePackage, after: OfficePackage, part: string, paths: readonly PptxObjectPathStep[][]) {
  const oldRoot = before.xml(part).documentElement, newRoot = after.xml(part).documentElement
  const oldTargets = paths.map((steps, index) => at(oldRoot, steps, `${part} paths[${index}] 原稿`))
  const newTargets = paths.map((steps, index) => at(newRoot, steps, `${part} paths[${index}] 候选`))
  for (let i = 0; i < oldTargets.length; i++) if (oldTargets[i]!.namespaceURI !== newTargets[i]!.namespaceURI
    || oldTargets[i]!.localName !== newTargets[i]!.localName) fail('目标根类型改变：' + part)
  if (masked(oldRoot, oldTargets) !== masked(newRoot, newTargets)) fail('XML 子树范围外发生变化：' + part)
}

function assertSelection(before: OfficePackage, after: OfficePackage, parts: readonly string[], selection: NonNullable<OfficeCardTarget['selection']>) {
  if (selection.format === 'docx') {
    if (!selection.wholeParagraphs?.length) fail('整包候选不能证明精确文字选区；请用 office.edit 修改文字范围')
    const main = before.main()
    if (parts.some(part => part !== main)) fail('候选改变了所选段落之外的部件')
    const roots = [before.xml(main).documentElement, after.xml(main).documentElement]
    const all = roots.map(root => descendants(root, NS.word, 'p'))
    if (all[0]!.length !== all[1]!.length) fail('仅段落选区的候选不能重排段落结构')
    const masks = roots.map((root, side) => masked(root, selection.wholeParagraphs!.map(index => all[side]![index] ?? fail('所选段落不存在'))))
    if (masks[0] !== masks[1]) fail('候选改变了所选段落之外的内容')
  } else if (selection.format === 'xlsx') {
    const oldSheet = sheets(before).find(sheet => sheet.name === selection.sheet), newSheet = sheets(after).find(sheet => sheet.name === selection.sheet)
    if (!oldSheet || !newSheet || oldSheet.part !== newSheet.part || parts.some(part => part !== oldSheet.part)) fail('候选改变了所选工作表之外的结构')
    const areas = xlsxSelectionRectangles(selection)
    const inside = (node: Element) => xlsxSelectionContains(areas, node.getAttribute('r') ?? '')
    const normalize = (pkg: OfficePackage, part: string) => {
      const root = pkg.xml(part).documentElement.cloneNode(true) as Element
      for (const node of descendants(root, NS.sheet, 'c')) if (inside(node)) node.parentNode!.removeChild(node)
      for (const node of descendants(root, NS.sheet, 'row')) if (!children(node, NS.sheet, 'c').length
        && Array.from(node.attributes).every(attr => attr.name === 'r')) node.parentNode!.removeChild(node)
      for (const node of children(root, NS.sheet, 'dimension')) node.parentNode!.removeChild(node)
      return signature(root)
    }
    if (normalize(before, oldSheet!.part) !== normalize(after, newSheet!.part)) fail('候选改变了所选单元格之外的内容或格式')
  } else {
    if (selection.text) fail('整包候选不能证明精确 PPT 文字选区；请用 office.edit 修改文字范围')
    if (parts.some(part => part !== selection.part)) fail('候选改变了所选 PPT 对象之外的部件')
    const roots = [before.xml(selection.part).documentElement, after.xml(selection.part).documentElement]
    const masks = roots.map(root => {
      const targets = selection.shapeIds.map(id => {
        const properties = descendants(root, NS.slide, 'cNvPr').filter(node => node.getAttribute('id') === id)
        if (properties.length !== 1 || !properties[0]!.parentNode?.parentNode) return fail('无法唯一定位所选 PPT 对象：' + id)
        return properties[0]!.parentNode!.parentNode as Element
      })
      if (selection.tableCells) {
        const table = descendants(targets[0], NS.drawing, 'tbl')[0] ?? fail('无法定位所选 PPT 表格')
        const rows = children(table, NS.drawing, 'tr').map(row => children(row, NS.drawing, 'tc'))
        const cells = selection.tableCells.map(({ row, column }) => rows[row]?.[column] ?? fail('所选 PPT 单元格不存在'))
        // Keep merge and span attributes visible to the comparison. A cell edit
        // may change its content and formatting, never the neighboring grid.
        return masked(root, cells, true)
      }
      return masked(root, targets)
    })
    if (masks[0] !== masks[1]) fail(selection.tableCells ? '候选改变了所选 PPT 单元格之外的内容或表格结构' : '候选改变了所选 PPT 对象之外的内容')
  }
}

/** A spreadsheet editor can rewrite shared strings, styles, dimensions and
 * formula caches on save. Only transplant identified input values. Retain
 * the issued workbook, including its relationships, formatting and rules. */
function selectedWorkbookCopy(original: Uint8Array, before: OfficePackage, after: OfficePackage,
  parts: string[], selection: Extract<OfficeCardTarget['selection'], { format: 'xlsx' }>) {
  const selected = sheets(before).find(sheet => sheet.name === selection.sheet)
  // Native confined edits, including style and formula edits, keep the full
  // cell XML. Only consider a copy when other package parts were rewritten.
  if (!selected || parts.every(part => part === selected.part)) return
  const selectedPart = selected.part
  if (!after.parts[selectedPart]) fail('找不到原工作表部件')
  const main = before.main()
  const packaging = new Set(['[Content_Types].xml', '_rels/.rels', main, selectedPart,
    path.posix.join(path.posix.dirname(main), '_rels', path.posix.basename(main) + '.rels')])
  function read(pkg: OfficePackage) {
    const book = inspectXlsx(pkg).sheets
    const connections = ['', main].flatMap(owner => inspectPartRelationships(pkg, owner).flatMap(rel => {
      if (rel.part && /\/(?:core-properties|extended-properties|custom-properties|styles|theme|sharedStrings|calcChain)$/.test(rel.type)) {
        packaging.add(rel.part)
        return []
      }
      return [JSON.stringify([owner, rel.type, rel.part ?? rel.target])]
    })).sort()
    const root = pkg.xml(main).documentElement
    const names = descendants(root, NS.sheet, 'definedName').map(node => {
      let ref = node.textContent ?? ''
      // A sheet qualifier can be quoted even if the name requires no quotes.
      for (const sheet of book) {
        const prefix = "'" + sheet.name.replaceAll("'", "''") + "'!"
        if (ref.startsWith(prefix)) { ref = sheet.name + '!' + ref.slice(prefix.length); break }
      }
      return JSON.stringify([node.getAttribute('name'), node.getAttribute('localSheetId'), ref])
    }).sort()
    const date1904 = ['1', 'true', 'on'].includes(children(root, NS.sheet, 'workbookPr')[0]?.getAttribute('date1904') ?? '')
    // The inspector compares grid structure, hidden axes, validation and
    // filter rules. Keep unmodelled objects and protection visible too.
    const views = new Set(['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData',
      'dataValidations', 'pageMargins', 'pageSetup', 'printOptions', 'headerFooter'])
    const other = Array.from(pkg.xml(selectedPart).documentElement.childNodes)
      .filter((node): node is Element => node.nodeType === 1)
      .filter(node => node.namespaceURI !== NS.sheet || !views.has(node.localName)).map(canonical)
    const protection = children(root, NS.sheet, 'workbookProtection').filter(node => node.attributes.length).map(canonical)
    const grids = book.map(({ cells, columnWidths, rowHeights, ...structure }) => {
      if (new Set(cells.map(cell => cell.cell)).size !== cells.length) fail('工作表存在重复的单元格地址')
      return structure
    })
    return { book, structure: { connections, names, date1904, grids, protection, other } }
  }
  const sent = read(before), returned = read(after)
  if (parts.some(part => !part.endsWith('/') && !packaging.has(part)) || !isDeepStrictEqual(sent.structure, returned.structure))
    fail('无法对应所选工作表的结构或依赖')
  // Later human edits are merged by the draft owner against this same base.
  const { edits, notices } = workbookCopyEdits(sent.book, returned.book, sent.book)
  if (notices.length || !edits.length) fail(notices[0] ?? '没有可确定的选区输入值变化')
  const areas = xlsxSelectionRectangles(selection)
  if (edits.some(edit => edit.sheet !== selection.sheet || !xlsxSelectionContains(areas, edit.cell)))
    fail('候选改变了所选单元格之外的内容')
  const projected = new OfficePackage(original)
  editXlsx(projected, { format: 'xlsx', operation: 'edit', edits })
  return { projected, count: edits.length }
}

/** General AI candidate policy is independent of the ordinary PPT canvas whitelist. */
export function validateOfficeFileCandidate(original: Uint8Array, bytes: Uint8Array, plan: OfficeCandidatePlan,
  selection?: OfficeCardTarget['selection']): Pick<OfficeContentResult, 'bytes' | 'changedParts' | 'diagnostics'> {
  verifyZip(bytes)
  const before = new OfficePackage(original), after = new OfficePackage(bytes), main = before.main()
  const namespace = plan.format === 'docx' ? NS.word : plan.format === 'xlsx' ? NS.sheet : NS.slide
  const rootName = plan.format === 'docx' ? 'document' : plan.format === 'xlsx' ? 'workbook' : 'presentation'
  if (after.main() !== main || before.xml(main).documentElement.namespaceURI !== namespace
    || after.xml(main).documentElement.namespaceURI !== namespace || after.xml(main).documentElement.localName !== rootName) fail('主文档身份或专业格式改变')
  const typesBefore = contentTypes(before), typesAfter = contentTypes(after)
  for (const [part, value] of typesBefore) if (after.parts[part] && typesAfter.get(part) !== value) fail('既有部件类型改变：' + part)
  const declarations = new Map<string, OfficeCandidateContent['changes'][number]>()
  const versionOf = (part: string) => before.parts[part] ? before.partVersion(part) : null
  for (const change of plan.changes ?? []) {
    if (declarations.has(change.part)) fail('重复的修改声明：' + change.part)
    if (versionOf(change.part) !== change.partVersion) fail('修改声明与已观察的部件版本不符：' + change.part)
    declarations.set(change.part, change)
  }
  for (const part of changed(before, after)) {
    const xml = /(?:\/xml|\+xml)$/i.test(typesAfter.get(part) ?? typesBefore.get(part) ?? '') || /\.(xml|rels)$/i.test(part)
    if (xml && after.parts[part]) after.xml(part)
    if (xml && before.parts[part] && after.parts[part]
      && signature(before.xml(part).documentElement) === signature(after.xml(part).documentElement)) {
      after.setBinary(part, before.parts[part]!); continue
    }
    // Only infer after ignoring equivalent XML. Never extend an explicit scope.
    if (plan.changes === undefined) declarations.set(part, { part, partVersion: versionOf(part) })
    const declaration = declarations.get(part) ?? fail('未声明的部件变化：' + part)
    if (declaration.paths && before.parts[part] && !after.parts[part]
      && !declaration.paths.some(steps => steps.length === 0)) fail('XML 子树范围声明不能删除整个部件：' + part)
    if (declaration.paths && before.parts[part] && after.parts[part]) {
      if (!xml) fail('二进制部件不能使用 XML 子树范围：' + part)
      assertXmlRanges(before, after, part, declaration.paths)
    }
  }
  let output = after.save(), parts = changed(before, after)
  const diagnostics: OfficeContentResult['diagnostics'] = []
  validateOfficePackageChanges(original, output, [...new Set([...Object.keys(before.parts), ...Object.keys(after.parts)])])
  if (selection) {
    if (selection.format !== plan.format) fail('选区与候选格式不符')
    const copy = selection.format === 'xlsx' && plan.changes === undefined
      ? selectedWorkbookCopy(original, before, after, parts, selection) : undefined
    if (copy) {
      output = copy.projected.save()
      parts = changed(before, copy.projected)
      validateOfficePackageChanges(original, output, parts)
      diagnostics.push({ code: 'xlsx-selected-inputs',
        message: `从另存回件中仅提取选区内 ${copy.count} 个单元格的输入值。公式、样式、行高、列宽和其他对象沿用原工作簿。` })
    }
    assertSelection(before, copy?.projected ?? after, parts, selection)
  }
  return { bytes: parts.length ? output : original, changedParts: parts, diagnostics }
}

export async function prepareOfficeFileCandidate(original: Uint8Array, bytes: Uint8Array, plan: OfficeCandidatePlan,
  selection?: OfficeCardTarget['selection']): Promise<OfficeContentResult> {
  const validated = validateOfficeFileCandidate(original, bytes, plan, selection)
  const pkg = new OfficePackage(validated.bytes)
  const previous = plan.format === 'xlsx' ? new OfficePackage(original) : undefined
  const calculation = previous && xlsxCalculationInputs(previous) !== xlsxCalculationInputs(pkg)
    ? await recalculateXlsx(pkg) : undefined
  if (previous) assertXlsxValidationChanges(previous, pkg)
  return { format: plan.format, bytes: pkg.save(), changedParts: [...new Set([...validated.changedParts, ...pkg.changed])],
    diagnostics: [...validated.diagnostics, ...(calculation?.diagnostics ?? [])], ...(calculation ? { calculation: calculation.calculation } : {}) }
}
