import path from 'node:path'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { XMLSerializer } from '@xmldom/xmldom'
import { OfficePackage, NS, children, descendants } from './officePackage'
import { prepareImageResource } from '../admittedImageResource'
import { parseDocumentMarkdown } from '../../../shared/document/markdown'
import { documentContentSchema, documentInlineSchema, type DocumentBlock, type FlowInline, type FlowTextContent } from '../../../shared/document/content'
import { docxFlowStyles } from './docxFlowStyles'
import type { NativeTableCellStyle } from '../../../shared/contracts/native-v1/types'
import type { FlowImportedTableLayout, FlowImportResult } from '../../../shared/workbench/flowImportDesktop'
import { OMML_NAMESPACE } from '../../../shared/document/omml'
import { importOmmlMath } from './ommlImport'

const id = () => randomUUID()
const elements = (node: Element) => Array.from(node.childNodes).filter((value): value is Element => value.nodeType === 1)
const val = (node: Element | undefined, key = 'val') => node?.hasAttributeNS(NS.word, key) ? node.getAttributeNS(NS.word, key)! : undefined
const first = (node: Element | undefined, name: string) => node ? children(node, NS.word, name)[0] : undefined
const plain = (text: string): FlowTextContent => ({ inlines: [{ type: 'text', text }] })
const imageMime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

/** Native Flow content only. Original files are read without alteration; resources become managed project bytes. */
export async function importFlowDocument(filename: string, bytes: Uint8Array): Promise<FlowImportResult> {
  const result: FlowImportResult = { name: path.basename(filename), blocks: [], assets: [], issues: [] }
  const imageIds = new Map<string, string>()
  const admit = async (key: string, image: Uint8Array, name: string): Promise<string | undefined> => {
    if (imageIds.has(key)) return imageIds.get(key)
    try {
      const resource = await prepareImageResource({ bytes: image, filename: name, mimeType: imageMime[path.extname(name).toLowerCase()] ?? '' }, id)
      const asset = { id: resource.meta.id, path: resource.meta.path, filename: name, kind: 'image' as const,
        mimeType: resource.meta.mimeType, byteLength: resource.bytes.length, width: resource.meta.width, height: resource.meta.height }
      result.assets.push({ asset, bytes: resource.bytes }); imageIds.set(key, asset.id); return asset.id
    } catch { result.issues.push(`图片 ${path.basename(name)} 未能导入；原文件仍保留，请单独添加受支持的图片。`); return undefined }
  }
  const extension = path.extname(filename).toLowerCase()
  if (extension === '.txt') {
    const text = decodeText(bytes, result.issues)
    result.blocks = text.split(/\r?\n/).map(line => ({ id: id(), type: 'paragraph', content: plain(line) }))
  } else if (extension === '.md' || extension === '.markdown') {
    const requested = new Map<string, string>()
    const parsed = parseDocumentMarkdown(decodeText(bytes, result.issues), { createId: id, target: 'flow', recoverUnsupportedBlocks: true,
      resolveImage: href => { const assetId = requested.get(href) ?? id(); requested.set(href, assetId); return { assetId, source: { kind: 'project' } } } })
    if (parsed.status === 'invalid') {
      result.blocks = [{ id: id(), type: 'paragraph', content: plain(parsed.source) }]
      result.issues.push(...parsed.diagnostics.map(item => `第 ${item.line} 行：${item.message}；原文保留为可编辑文字。`))
    } else {
      result.blocks = parsed.document.content.blocks
      result.issues.push(...parsed.diagnostics.map(item => item.message))
      const root = await fs.realpath(path.dirname(filename))
      for (const [href, assetId] of requested) {
        try {
          if (/^[a-z][a-z0-9+.-]*:/i.test(href) || path.isAbsolute(href)) throw new Error('不是本地相对素材')
          const source = await fs.realpath(path.resolve(root, decodeURIComponent(href))), relative = path.relative(root, source)
          if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('素材在来源目录之外')
          const added = await admit(href, new Uint8Array(await fs.readFile(source)), path.basename(source))
          if (added) {
            const entry = result.assets.find(entry => entry.asset.id === added)!
            entry.asset = { ...entry.asset, id: assetId }; imageIds.set(href, assetId)
          }
        } catch { result.issues.push(`图片 ${href} 无法从来源目录读取；请单独添加图片。`) }
      }
      const missing = new Set([...requested.values()].filter(assetId => !result.assets.some(entry => entry.asset.id === assetId)))
      const repair = (blocks: DocumentBlock[]): DocumentBlock[] => blocks.map(block => block.type === 'media' && block.assetId && missing.has(block.assetId)
        ? { id: block.id, type: 'paragraph', content: plain(`[图片：${block.altText || '未能读取'}]`) } : block.type === 'section' ? { ...block, blocks: repair(block.blocks) } : block)
      result.blocks = repair(result.blocks)
    }
  } else if (extension === '.docx') {
    const pkg = new OfficePackage(bytes), main = pkg.main(), doc = pkg.xml(main)
    const body = descendants(doc, NS.word, 'body')[0]
    if (!body) throw new Error('DOCX 没有可读取的正文')
    const relationships = pkg.relationships(main)
    const styles = docxFlowStyles(pkg, main, relationships, result.issues)
    const listCounters = new Map<string, number>()
    const paragraph = async (p: Element): Promise<{ block: DocumentBlock; images: DocumentBlock[]; list: ReturnType<typeof styles.paragraph>['list'] }> => {
      const { inherited, level, quote, textAlign, lineSpacing, list } = styles.paragraph(p)
      const fields: { instruction: string; target?: string }[] = []
      const inlines: FlowInline[] = [], images: DocumentBlock[] = []
      const visit = async (node: Element, href?: string) => {
        const linkId = node.getAttributeNS(NS.officeRelationship, 'id') ?? ''
        const anchor = val(node, 'anchor')
        if (node.localName === 'AlternateContent') {
          const choice = elements(node).find(child => child.localName === 'Choice') ?? elements(node).find(child => child.localName === 'Fallback')
          if (choice) await visit(choice, href)
          return
        }
        const target = node.localName === 'hyperlink' ? styles.links.get(linkId) ?? (anchor ? '#' + anchor : undefined)
          : node.localName === 'fldSimple' ? fieldHyperlink(val(node, 'instr')) : href ?? fields.at(-1)?.target
        if (node.localName === 'oMath' && node.namespaceURI === OMML_NAMESPACE) {
          try {
            const formula = importOmmlMath(node), style = { ...(inherited.fontSize ? { fontSize: inherited.fontSize } : {}), ...(inherited.color ? { color: inherited.color } : {}) }
            inlines.push(documentInlineSchema.parse({ type: 'math', formulaId: id(), ...formula, ...(Object.keys(style).length ? { style } : {}), ...(target && /^(https?:|mailto:|#)/i.test(target) ? { link: { href: target } } : {}) }))
          } catch (error) {
            inlines.push({ type: 'text', text: new XMLSerializer().serializeToString(node), code: true })
            result.issues.push(`Word 公式未能映射：${error instanceof Error ? error.message : String(error)}；完整 OMML 原式保留为可编辑文字。`)
          }
        } else if (node.localName === 'r' && node.namespaceURI === NS.word) {
          const style = styles.run(node, inherited)
          let text = ''
          for (const part of elements(node)) {
            if (part.localName === 'fldChar') {
              const marker = val(part, 'fldCharType'), field = fields.at(-1)
              if (marker === 'begin') fields.push({ instruction: '' })
              else if (field && marker === 'separate') field.target = fieldHyperlink(field.instruction)
              else if (marker === 'end') fields.pop()
            } else if (part.localName === 'instrText' && fields.length) fields.at(-1)!.instruction += part.textContent ?? ''
            else if (part.localName === 't') text += part.textContent ?? ''
            else if (part.localName === 'tab') text += '\t'
            else if (part.localName === 'br' || part.localName === 'cr') text += '\n'
            else if (part.localName === 'noBreakHyphen') text += '\u2011'
            else if (part.localName === 'softHyphen') text += '\u00ad'
          }
          if (text) inlines.push({ type: 'text', text, style, ...(target && /^(https?:|mailto:|#)/i.test(target) ? { link: { href: target } } : {}) })
          // DrawingML can contain a VML fallback of the same text box. Visit only the chosen branch.
          for (const box of drawingParts(node, NS.word, 'txbxContent')) {
            for (const item of children(box, NS.word, 'p')) {
              const nested = await paragraph(item)
              images.push(nested.block, ...nested.images)
            }
          }
          for (const blip of drawingParts(node, NS.drawing, 'blip')) {
            const embedded = blip.getAttributeNS(NS.officeRelationship, 'embed') ?? '', part = relationships.get(embedded)
            const assetId = part && pkg.parts[part] ? await admit(part, pkg.parts[part], path.posix.basename(part)) : undefined
            if (assetId) {
              const altText = descendants(node, 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'docPr')[0]?.getAttribute('descr') ?? ''
              images.push({ id: id(), type: 'media', assetId, mediaKind: 'image', layout: 'content-width', altText: altText.slice(0, 4000), ...pictureCrop(blip) })
            }
            else if (!part) result.issues.push('Word 中一张链接图片缺少内嵌资源；原文件保留。')
          }
        } else if (!['del', 'moveFrom'].includes(node.localName)) for (const child of elements(node)) await visit(child, target)
      }
      for (const child of elements(p)) if (child.localName !== 'pPr') await visit(child)
      const common = { id: id(), content: { inlines }, ...(textAlign ? { textAlign } : {}), ...(lineSpacing !== undefined ? { lineSpacing } : {}) }
      // Baseline is a run attribute, not a paragraph appearance field.
      const { baseline: _baseline, ...textDefaults } = inherited
      const block: DocumentBlock = level ? { ...common, type: 'heading', level: level as 1 | 2 | 3 | 4 | 5 | 6 }
        : quote ? { ...common, type: 'quote' } : { ...common, type: 'paragraph', textDefaults }
      return { block, images, list }
    }
    const firstBodyElement = elements(body)[0]
    const readBlocks = async (parent: Element) => {
      let listKey = ''
      for (const element of elements(parent)) {
        if (element.localName === 'p') {
          const parsed = await paragraph(element)
          // A Flow export adds the surface title as a Word paragraph. Restore that title
          // once, retaining ordinary Word titles and paragraphs containing additional objects.
          if (element === firstBodyElement && val(first(first(element, 'pPr'), 'pStyle')) === 'GuolingFlowTitle'
            && !parsed.images.length && !parsed.list && 'content' in parsed.block && parsed.block.content.inlines.length
            && parsed.block.content.inlines.every(inline => inline.type === 'text' && !inline.link)) {
            const title = parsed.block.content.inlines.map(inline => inline.type === 'text' ? inline.text : '').join('')
            if (title.trim()) { result.surfaceTitle = title; continue }
          }
          if (parsed.list && parsed.block.type === 'paragraph') {
            const key = `${parsed.list.numId}:${parsed.list.level}`, last = result.blocks.at(-1)
            const start = listCounters.get(key) ?? parsed.list.start
            const list = parsed.list
            if (key === listKey && last?.type === 'list' && last.items.length < 10000) last.items.push({ id: parsed.block.id, content: parsed.block.content })
            else result.blocks.push({ id: id(), type: 'list', ordered: list.ordered, ...(list.ordered && start !== 1 ? { start } : {}), items: [{ id: parsed.block.id, content: parsed.block.content }] })
            listCounters.set(key, start + 1)
            // Nested counters restart after an item at a shallower level.
            for (let depth = Number(list.level) + 1; depth <= 8 && depth >= 1; depth++) listCounters.delete(list.numId + ':' + depth)
            listKey = key
            if (parsed.list.level !== '0') result.issues.push('嵌套列表已按阅读顺序保留，缩进层级简化。')
          } else { result.blocks.push(parsed.block); listKey = '' }
          result.blocks.push(...parsed.images)
          if (parsed.images.length) { listKey = ''; if (parsed.images.some(item => item.type === 'media')) result.issues.push('正文内图片已保留在所属段落下方，按 Flow 内容宽度展示；Word 行内位置和尺寸可继续整理。') }
        } else if (element.localName === 'tbl') {
          const table = await readTable(element, paragraph, result.issues)
          result.blocks.push(table.block, ...table.images)
          if (table.layout) {
            result.tableLayouts ??= {}
            result.tableLayouts[table.block.id] = table.layout
          }
          listKey = ''
        }
        else if (element.localName === 'sdt') { const content = first(element, 'sdtContent'); if (content) await readBlocks(content) }
        else if (['ins', 'moveTo', 'customXml', 'smartTag'].includes(element.localName)) await readBlocks(element)
        else if (element.localName === 'AlternateContent') {
          const choice = elements(element).find(child => child.localName === 'Choice') ?? elements(element).find(child => child.localName === 'Fallback')
          if (choice) await readBlocks(choice)
        }
      }
    }
    await readBlocks(body)
    const has = (name: string) => descendants(body, NS.word, name).length > 0
    if (['del', 'ins', 'moveFrom', 'moveTo'].some(has)) result.issues.push('Flow 显示接受修订后的正文，修订历史保留在原件中。')
    if (['headerReference', 'footerReference'].some(has)) result.issues.push('页眉和页脚保留在 Word 中，未作为 Flow 正文重复导入。')
    if (['commentReference', 'footnoteReference', 'endnoteReference'].some(has)) result.issues.push('批注、脚注和尾注保留在 Word 中，未转换为正文。')
    if (descendants(body, 'http://schemas.openxmlformats.org/drawingml/2006/chart', 'chart').length) result.issues.push('内嵌图表保留在 Word 中，未转换为 Flow 图表。')
    if (descendants(body, NS.word, 'txbxContent').length || descendants(body, 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'anchor').length) result.issues.push('Word 浮动对象按正文阅读顺序导入，不复刻分页和浮动位置。')
  } else throw new Error('支持导入 DOCX、MD 和 TXT 文档')
  if (!result.blocks.length) result.blocks = [{ id: id(), type: 'paragraph', content: { inlines: [] } }]
  result.blocks = documentContentSchema.parse({ blocks: result.blocks }).blocks
  result.issues = [...new Set(result.issues)]
  return result
}

function decodeText(bytes: Uint8Array, issues: string[]): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.slice(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.slice(2))
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { issues.push('源文件不是 UTF-8，按 GB18030 读取；请核对文字。'); return new TextDecoder('gb18030').decode(bytes) }
}
function fieldHyperlink(instruction?: string) {
  const match = /^\s*HYPERLINK\s+(?:(\\l)\s+)?(?:"([^"]+)"|(\S+))/i.exec(instruction ?? '')
  if (match) return (match[1] ? '#' : '') + (match[2] ?? match[3])
}

function drawingParts(run: Element, namespace: string, name: string): Element[] {
  return descendants(run, namespace, name).filter(part => {
    for (let parent = part.parentNode as Element; parent && parent !== run; parent = parent.parentNode as Element) {
      if (parent.localName === 'txbxContent') return false
      if (parent.parentNode && (parent.parentNode as Element).localName === 'AlternateContent') {
        const variants = elements(parent.parentNode as Element)
        if ((variants.find(child => child.localName === 'Choice') ?? variants[0]) !== parent) return false
      }
    }
    return true
  })
}
function pictureCrop(blip: Element) {
  const rect = children(blip.parentNode as Element, NS.drawing, 'srcRect')[0]
  if (!rect) return {}
  const fraction = (key: string) => Number(rect.getAttribute(key) ?? 0) / 100000
  const crop = { left: fraction('l'), right: fraction('r'), top: fraction('t'), bottom: fraction('b') }
  return Object.values(crop).every(value => value >= 0) && crop.left + crop.right < 0.99 && crop.top + crop.bottom < 0.99 ? { crop } : {}
}
async function readTable(table: Element, paragraph: (p: Element) => Promise<{ block: DocumentBlock; images: DocumentBlock[] }>, issues: string[]): Promise<{ block: DocumentBlock; images: DocumentBlock[]; layout?: FlowImportedTableLayout }> {
  const images: DocumentBlock[] = []
  const wordRows = children(table, NS.word, 'tr')
  const grid = first(table, 'tblGrid')
  const integer = (node: Element | undefined, fallback: number) => {
    const count = Number(val(node))
    if (!Number.isSafeInteger(count) || count < fallback) return fallback
    return count
  }
  const before = (row: Element) => integer(first(first(row, 'trPr'), 'gridBefore'), 0)
  const spanOf = (cell: Element) => integer(first(first(cell, 'tcPr'), 'gridSpan'), 1)
  let width = Math.max(1, grid ? children(grid, NS.word, 'gridCol').length : 0)
  for (const row of wordRows) width = Math.max(width, before(row) + children(row, NS.word, 'tc').reduce((sum, cell) => sum + spanOf(cell), 0)
    + integer(first(first(row, 'trPr'), 'gridAfter'), 0))
  if (width > 100 || wordRows.length > 1000) {
    // Native table limits apply before allocation. Preserve every paragraph of oversized tables as editable text.
    const inlines: FlowInline[] = []
    for (const [rowIndex, row] of wordRows.entries()) {
      if (rowIndex) inlines.push({ type: 'text', text: '\n' })
      for (const [columnIndex, cell] of children(row, NS.word, 'tc').entries()) {
        if (columnIndex) inlines.push({ type: 'text', text: '\t' })
        for (const [index, p] of drawingParts(cell, NS.word, 'p').entries()) {
          const parsed = await paragraph(p)
          if (index) inlines.push({ type: 'text', text: '\n' })
          if ('content' in parsed.block) inlines.push(...parsed.block.content.inlines)
          images.push(...parsed.images)
        }
      }
    }
    issues.push('超出原生表格容量的表格已按行列保留为可编辑文本。')
    return { block: { id: id(), type: 'paragraph', content: { inlines } }, images }
  }
  const columns = Array.from({ length: width }, () => ({ id: id(), header: { inlines: [] } as FlowTextContent })), rows = wordRows.map(() => ({ id: id(), cells: Object.fromEntries(columns.map(column => [column.id, { inlines: [] } as FlowTextContent])) }))
  const layout: FlowImportedTableLayout = { widths: {}, heights: {}, cells: {} }
  const pixels = (value: number, min: number) => Math.min(2000, Math.max(min, value / 15))
  if (grid) children(grid, NS.word, 'gridCol').forEach((column, index) => {
    const size = Number(val(column, 'w'))
    if (size > 0) layout.widths[columns[index].id] = pixels(size, 24)
  })
  const merges: { rowIds: string[]; columnIds: string[] }[] = [], active = new Map<number, { row: number; span: number; merge: { rowIds: string[]; columnIds: string[] } }>()
  for (let r = 0; r < wordRows.length; r++) {
    const rowId = rows[r].id
    const height = Number(val(first(first(wordRows[r], 'trPr'), 'trHeight')))
    if (height > 0) layout.heights[rowId] = pixels(height, 20)
    let c = before(wordRows[r]); const continued = new Set<number>()
    for (const cell of children(wordRows[r], NS.word, 'tc')) {
      const properties = first(cell, 'tcPr'), span = spanOf(cell), vertical = first(properties, 'vMerge')
      const texts = await Promise.all(drawingParts(cell, NS.word, 'p').map(paragraph))
      const inlines = texts.flatMap((entry, index) => 'content' in entry.block ? [...(index ? [{ type: 'text' as const, text: '\n' }] : []), ...entry.block.content.inlines] : [])
      images.push(...texts.flatMap(entry => entry.images))
      if (texts.some(entry => entry.images.length)) issues.push('表格内图片已保留在表格下方，可继续移动和编辑。')
      if (descendants(cell, NS.word, 'tbl').length) issues.push('嵌套表格按单元格阅读顺序保留文字；内层网格需继续整理。')
      const old = active.get(c)
      if (vertical && val(vertical) !== 'restart' && old && old.span === span) {
        old.merge.rowIds.push(rows[r].id); continued.add(c)
        if (inlines.some(inline => inline.type !== 'text' || inline.text)) rows[old.row].cells[columns[c].id].inlines.push({ type: 'text', text: '\n' }, ...inlines)
      } else {
        const columnId = columns[c].id
        rows[r].cells[columnId] = { inlines }
        const width = first(properties, 'tcW')
        if (span === 1 && !layout.widths[columnId] && val(width, 'type') === 'dxa' && Number(val(width, 'w')) > 0)
          layout.widths[columnId] = pixels(Number(val(width, 'w')), 24)
        const style: NativeTableCellStyle = {}
        const shading = first(properties, 'shd'), fill = val(shading, 'fill'), alignment = val(first(properties, 'vAlign'))
        if (val(shading) === 'nil') style.fillOpacity = 0
        else if (fill && /^[a-f0-9]{6}$/i.test(fill)) { style.fillColor = '#' + fill; style.fillOpacity = 1 }
        if (alignment === 'top' || alignment === 'bottom' || alignment === 'center') style.verticalAlign = alignment === 'center' ? 'middle' : alignment
        const firstBlock = texts[0]?.block
        if (firstBlock && 'textAlign' in firstBlock && firstBlock.textAlign) style.horizontalAlign = firstBlock.textAlign
        if (Object.keys(style).length) {
          layout.cells[rowId] ??= {}
          layout.cells[rowId][columnId] = style
        }
        if (span > 1 || vertical && val(vertical) === 'restart') {
          const merge = { rowIds: [rows[r].id], columnIds: columns.slice(c, c + span).map(column => column.id) }
          merges.push(merge)
          if (vertical) { active.set(c, { row: r, span, merge }); continued.add(c) }
        }
      }
      c += span
    }
    for (const column of active.keys()) if (!continued.has(column)) active.delete(column)
  }
  const header = first(first(wordRows[0], 'trPr'), 'tblHeader')
  const headerEnabled = Boolean(header && !['false', 'off', '0'].includes(val(header) ?? '') && rows.length > 1 && !merges.some(merge => merge.rowIds.includes(rows[0].id)))
  if (headerEnabled) {
    const firstRow = rows.shift()!
    for (const column of columns) column.header = firstRow.cells[column.id]
    delete layout.cells[firstRow.id]
    delete layout.heights[firstRow.id]
  }
  const hasLayout = Object.values(layout).some(entries => Object.keys(entries).length)
  return { ...(hasLayout ? { layout } : {}), block: { id: id(), type: 'table', headerEnabled, columns, rows, merges: merges.filter(merge => merge.rowIds.length * merge.columnIds.length > 1) }, images }
}
