import { zip } from 'fflate'
import { embeddedOfficeAsset } from '../../core/course/embeddedOffice'
import { readFieldWorkbook } from '../../core/course/embeddedOfficeFields'
import type { OfficeInternalReference } from '../../shared/contracts/component-platform/project'
import type { EmbeddedOfficeFieldEdit } from '../../shared/workbench/embeddedOffice'
import { readLinkedCell } from '../../shared/workbench/officeCellValue'
import type { OfficeFieldSource } from '../../shared/workbench/officeFields'
import { wordSources } from '../../shared/workbench/wordSources'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { CapturedCourseTarget } from '../documents/CourseV10DocumentBridge'

type Target = Pick<CapturedCourseTarget, 'project' | 'resources'>
type Links = Extract<EmbeddedOfficeFieldEdit, { type: 'externalize' }>['links']
type File = { id: string; name: string; format: 'xlsx' | 'docx' | 'pptx'; linked: number }
type Prepared = {
  file: File
  bytes: Uint8Array
  version: string
  dependencies: Set<Prepared>
  warnings: string[]
  word?: ReturnType<typeof wordSources>
  sheets?: Worksheet[]
}

function stem(name: string | undefined, fallback: string) {
  const base = name?.split(/[\\/]/).pop()?.normalize('NFC').replace(/\.(xlsx|docx|pptx|glx)$/i, '')
    .replace(/[<>:"|?*\p{Cc}]/gu, '_').trim().slice(0, 200).replace(/[ .]+$/, '') || fallback
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base) ? '_' + base : base
}

/** Take only the adopted GLX revision. A filename is assigned to an asset ID
 * once, independent of its placements or of any old workspace path. */
export async function prepareOfficeBundle(target: Target, selected: string[]) {
  if (!selected.length) throw new Error('请先选择要取出的 Word 文档或 PPT 演示文稿。')
  const office = window.desktopAPI?.embeddedOffice
  if (!office) throw new Error('当前环境无法取出内嵌文稿。')
  const { assets } = target.project
  const names = new Set<string>()
  const documents = new Map<string, Promise<Prepared>>()
  function filename(id: string, format: File['format']) {
    const base = stem(assets[id]?.filename, { xlsx: '工作簿', docx: '文档', pptx: '演示文稿' }[format])
    let name = base + '.' + format
    for (let n = 2; names.has(name.toLowerCase()); n++) name = base + '（' + n + '）.' + format
    names.add(name.toLowerCase())
    return name
  }
  async function workbook(id: string): Promise<Prepared> {
    const run = window.desktopAPI?.embeddedWorkbook
    if (!run) throw new Error('当前环境无法读取工作簿。')
    const snapshot = await readFieldWorkbook(target, id, request => run({ ...request, delivery: true }))
    return { file: { id, format: 'xlsx', name: filename(id, 'xlsx'), linked: 0 }, bytes: snapshot.bytes,
      version: snapshot.binding.fileVersion, sheets: snapshot.inspection.sheets, dependencies: new Set(), warnings: [] }
  }
  async function resolve(ref: OfficeInternalReference, format: 'docx' | 'pptx', text: string) {
    const { assetId: id } = ref
    let source: OfficeFieldSource, dependency: Prepared, value: string
    if ('target' in ref) {
      if (format !== 'pptx' || !assets[id]?.officeVersion || !/\.docx$/i.test(assets[id].path))
        throw new Error('缺少对应的内嵌 Word 文档。')
      dependency = await prepare(id)
      // Read the delivered Word file. An internal field removed from that
      // copy cannot serve as a paragraph anchor in the receiving workspace.
      value = dependency.word!.value(ref.target)
      source = { kind: 'docx', path: dependency.file.name, target: ref.target, mode: 'live' }
    } else {
      if (!assets[id]?.workbookVersion) throw new Error('缺少对应的内嵌 Excel 工作簿。')
      dependency = await prepare(id)
      value = readLinkedCell(dependency.sheets!, ref)
      source = { path: dependency.file.name, sheet: ref.sheet, cell: ref.cell, mode: 'live' }
    }
    if (text !== value) throw new Error('来源读数与当前文字不一致。')
    return { dependency, source }
  }
  async function document(id: string): Promise<Prepared> {
    const { version, ...original } = embeddedOfficeAsset(target, id)
    const input = { ...original, expectedVersion: version }
    const snapshot = await office!(input)
    const { format } = original, name = filename(id, format)
    const refs = assets[id].officeCells ?? {}
    const info = snapshot.fieldInfo
    if (!info) throw new Error('无法核对「' + name + '」中的引用。')
    const labels = new Map(info.paragraphs.map(p => [p.id, p.label]))
    const pending = new Set(Object.keys(refs))
    const links: Links = Object.create(null)
    const dependencies = new Set<Prepared>(), warnings: string[] = []
    for (const field of info.fields) {
      const key = field.id
      pending.delete(key)
      try {
        if (field.source) throw new Error('原有外部关联不随包带出。')
        if (field.duplicateId) throw new Error('相同字段出现多次，无法确认来源。')
        if (field.conflict) throw new Error('这处文字已手动修改。')
        if (!Object.hasOwn(refs, key)) throw new Error('缺少工程内的来源记录。')
        const { dependency, source } = await resolve(refs[key], format, field.value)
        links[key] = { source, adoptedVersion: dependency.version }
        dependencies.add(dependency)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        warnings.push(name + ' · ' + (labels.get(field.paragraphId) ?? field.paragraphId) + ' · ' + reason + '保留当前文字。')
      }
    }
    if (pending.size) warnings.push(name + ' · ' + pending.size + ' 处关联已找不到原文字标记，保留当前内容。')
    const result = info.fields.length
      ? await office!({ ...input, fieldEdit: { type: 'externalize', links } }) : snapshot
    const word = result.inspection.format === 'docx'
      ? wordSources(result.inspection, result.fieldInfo?.fields) : undefined
    return { file: { id, name, format, linked: Object.keys(links).length }, dependencies, warnings, word,
      bytes: result.bytes, version: result.binding.fileVersion }
  }
  function prepare(id: string) {
    let task = documents.get(id)
    if (!task) {
      task = assets[id]?.workbookVersion ? workbook(id) : document(id)
      documents.set(id, task)
    }
    return task
  }
  // A source inspected to resolve a stale field is not itself consent to
  // include that entire workbook. Walk only links actually kept in the ZIP.
  const included = new Set<Prepared>()
  function include(doc: Prepared) {
    if (included.has(doc)) return
    doc.dependencies.forEach(include)
    included.add(doc)
  }
  for (const id of new Set(selected)) {
    if (!assets[id]?.officeVersion) throw new Error('所选文稿已变化，请重新选择 Word 文档或 PPT 演示文稿。')
    include(await prepare(id))
  }
  const parts = [...included]
  const entries = Object.fromEntries(parts.map(doc => [doc.file.name, doc.bytes]))
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    zip(entries, { level: 0 }, (error, data) => error ? reject(error) : resolve(data))
  })
  return { files: parts.map(doc => doc.file), warnings: parts.flatMap(doc => doc.warnings),
    officeCopies: parts.map(doc => ({ id: doc.file.id, bytes: doc.bytes })),
    bytes, suggestedName: stem(target.project.title, '工程') + '（联动 Office）.zip' }
}
