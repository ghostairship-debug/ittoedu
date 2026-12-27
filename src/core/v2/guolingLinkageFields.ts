import { nanoid } from 'nanoid'
import type { OfficeLinkRead } from '../tools/OfficeContentTools'
import type { EmbeddedOfficeFieldEdit, EmbeddedOfficeFormat, EmbeddedOfficeSnapshot } from '../../shared/workbench/embeddedOffice'
import { displayCell, rangeReadings, readCell, readLinkedCell } from '../../shared/workbench/officeCellValue'
import { isWordSource } from '../../shared/workbench/officeFields'
import { officeTableTargets } from '../../shared/workbench/officeTableTargets'
import { wordSources } from '../../shared/workbench/wordSources'
import { workspaceOfficeLinksRequestSchema } from '../../shared/workbench/workspaceOfficeLinks'
import { checkedOffice, wordReference, type GuolingLinkageAdapters } from './guolingLinkage'
import { trackWorkbookReferences } from './guolingWorkbookReferences'
import type { ProjectData } from './guolingProject'
import { sourceIndex } from './projectPaths'

type Link = ProjectData['bindings']['links'][number]
const relative = (path: string) => path.replace(/^project:/, '')

/** A GLX field stores a marker in OOXML and one relationship in bindings.
 * Its source is always another original in this same detached revision. */
export function guolingFields(project: ProjectData, path: string, format: EmbeddedOfficeFormat, adapters: GuolingLinkageAdapters) {
  const resolve = sourceIndex(Object.keys(project.files))
  const links = project.bindings.links
  const targetLinks = () => links.filter(link => link.to.path === path)
  function original(requested: string) {
    const id = resolve(relative(requested)), bytes = project.files[id]
    if (!(bytes instanceof Uint8Array)) throw new Error('找不到工程内的 Office 原件 ' + id)
    return { id, name: id.split('/').at(-1), bytes }
  }
  const target = { ...original(path), format }
  async function workbook(source: string) {
    const book = original(source)
    if (!/\.xlsx$/i.test(book.id)) throw new Error('请选择工程内的 Excel 原件。')
    const { snapshot } = await adapters.workbook(book)
    return { ...book, sheets: snapshot.inspection.sheets, version: snapshot.binding.fileVersion }
  }
  async function word(source: string) {
    const doc = original(source)
    if (format !== 'pptx' || !/\.docx$/i.test(doc.id)) throw new Error('Word 文字只能关联到演示文稿。')
    const { inspection, fieldInfo, binding } = await adapters.office({ ...doc, format: 'docx' })
    if (inspection.format !== 'docx') throw new Error('请选择 Word 原件。')
    return { id: doc.id, ...wordSources(inspection, fieldInfo?.fields), version: binding.fileVersion }
  }
  function summary(snapshot: EmbeddedOfficeSnapshot) {
    const relations = targetLinks()
    const sources = new Map(relations.map(link => [link.to.field, link.from]))
    const fields = snapshot.fieldInfo?.fields.map(f => ({ ...f, from: sources.get(f.id) })) ?? []
    const skipped = snapshot.fieldInfo?.range?.filter(cell => !cell.fieldId) ?? []
    const notices = skipped.map(cell => cell.cell + '：' + (cell.reason ?? '未能关联此单元格'))
    return { format, relations, fields, notices, paragraphs: snapshot.fieldInfo?.paragraphs ?? [],
      tables: officeTableTargets(snapshot.inspection), conflicts: fields.filter(f => f.conflict).map(f => f.id),
      usage: 'office.edit 传 content={format,field}。field 用 {action:"bind",paragraphId,start,text,source}，start 为段内零基位置，text 为原文。换源用 {action:"relink",id,source}，刷新或解除用 {action:"refresh"或"unlink",id}。'
        + '来源用工程内的 {path,sheet,cell,mode:"live"}。'
        + (format === 'pptx' ? '还可用 {kind:"docx",path,target,mode:"live"}，target 取 word 中的值。' : '')
        + '整表先用 links 传 {path,sheet,range,mode:"live",target} 预览，再用 {action:"bindRange",target,source,version}，后三项沿用 range 回执。' }
  }
  async function inspect(snapshot: EmbeddedOfficeSnapshot, query: OfficeLinkRead) {
    const info = summary(snapshot)
    if (query === true) return info
    if (query.workbook) throw new Error('请直接选择工程内的 .xlsx 路径。')
    if (/\.docx$/i.test(query.path) && !('range' in query)) {
      const doc = await word(query.path)
      return { ...info, sourcePath: doc.id, sourceVersion: doc.version, word: doc.items }
    }
    const book = await workbook(query.path)
    const sourceInfo = { ...info, sourcePath: book.id, sourceVersion: book.version }
    if ('range' in query) {
      if (query.mode !== 'live') throw new Error('工程内部只支持实时关联。')
      const source = { path: book.id, sheet: query.sheet, range: query.range, mode: query.mode }
      const preview = await adapters.office({ ...target,
        fieldEdit: { type: 'bindRange', target: query.target, rows: rangeReadings(book.sheets, source), preview: true } })
      return { ...sourceInfo, range: { version: book.version, source, target: query.target, cells: preview.fieldInfo?.range } }
    }
    const sheets = book.sheets.filter(s => !s.state)
    const sheet = query.sheet ? sheets.find(s => s.name === query.sheet) : sheets[0]
    if (!sheet) throw new Error('工作表不存在或已隐藏。')
    const cells = sheet.cells.flatMap(entry => {
      const value = displayCell(sheet, entry)
      return value ? [{ cell: entry.cell, value }] : []
    })
    return { ...sourceInfo, workbook: { sheets: sheets.map(s => s.name), sheet: sheet.name, cells } }
  }
  function connect(field: string, from: Link['from']) {
    const prior = links.find(link => link.to.path === path && link.to.field === field)
    if (prior) prior.from = from
    else links.push({ id: nanoid(), from, to: { path, field } })
  }
  async function edit(input: Record<string, unknown>) {
    // The gateway marks project Office tool paths with "project:". Nested
    // source references can use the same spelling but persist as local names.
    const raw = input.source
    const request = workspaceOfficeLinksRequestSchema.shape.request.parse(
      raw && typeof raw === 'object' && 'path' in raw && typeof raw.path === 'string'
        ? { ...input, source: { ...raw, path: relative(raw.path) } } : input)
    if ('source' in request && (request.source.mode !== 'live' || 'embedded' in request.source || 'anchor' in request.source))
      throw new Error('请在本工程中选择实时关联的原件。')
    const run = (fieldEdit: EmbeddedOfficeFieldEdit) => checkedOffice(adapters.office)({ ...target, fieldEdit })
    if (request.action === 'bindRange') {
      const { source } = request, book = await workbook(source.path)
      if (book.version !== request.version) throw new Error('工作簿已改变，请重新预览区域。')
      const snapshot = await run({ type: 'bindRange', target: request.target, rows: rangeReadings(book.sheets, source) })
      if (!snapshot.fieldInfo?.range?.some(cell => cell.fieldId))
        throw new Error('所选区域没有可关联的单元格。' + (snapshot.fieldInfo?.range?.[0]?.reason ?? ''))
      for (const cell of snapshot.fieldInfo?.range ?? []) if (cell.fieldId)
        connect(cell.fieldId, { path: book.id, sheet: source.sheet, field: cell.cell })
      return snapshot
    }
    if (request.action === 'bind' || request.action === 'relink') {
      const { source } = request
      let from: Link['from'], value: string, version: string
      if (isWordSource(source)) {
        const doc = await word(source.path), t = source.target
        value = doc.value(t)
        version = doc.version
        from = { path: doc.id, field: t.kind === 'field' ? t.id : t.kind === 'paragraph' ? t.paraId : 'title', wordTarget: t }
      } else {
        const book = await workbook(source.path)
        value = readCell(book.sheets, source)
        version = book.version
        from = { path: book.id, sheet: source.sheet, field: source.cell }
      }
      if (request.sourceVersion && request.sourceVersion !== version) throw new Error('关联来源已改变，请重新读取。')
      const id = request.action === 'bind' ? nanoid() : request.id
      const snapshot = await run(request.action === 'bind'
        ? { type: 'bind', paragraphId: request.paragraphId, start: request.start, text: request.text, id, value }
        : { type: 'convert', id, value })
      connect(id, from)
      return snapshot
    }
    if (request.action === 'unlink') {
      const snapshot = await run({ type: 'unlink', id: request.id })
      const index = links.findIndex(link => link.to.path === path && link.to.field === request.id)
      if (index >= 0) links.splice(index, 1)
      return snapshot
    }
    if (request.action === 'refresh' && request.id && Object.keys(request).length === 2) {
      const link = targetLinks().find(link => link.to.field === request.id)
      if (!link) throw new Error('未找到这处工程内关联。')
      const { from } = link
      let value: string
      if (/\.docx$/i.test(from.path)) value = (await word(from.path)).value(wordReference(from).target)
      else {
        const { id, bytes, sheets } = await workbook(from.path)
        const refs = trackWorkbookReferences({ links: [structuredClone(link)] }, id, bytes, bytes, { format: 'xlsx', edits: [] })
        value = readLinkedCell(sheets, refs.get(link.id)!)
      }
      return run({ type: 'refresh', values: { [request.id]: value } })
    }
    throw new Error('刷新与解除关联请指定单一字段 id。')
  }
  return { inspect, edit, summary }
}
