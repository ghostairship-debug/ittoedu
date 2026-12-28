import type { ExecutionFileContext, ExecutionFileReference } from '../../shared/workbench/fileContext'
import { focusPathKey, pptxTableCellsLabel, type FocusedWorkbenchFile } from './officeFocus'

export type FileReferenceChoice = ExecutionFileReference['scope'] | 'focus'
export type ExplicitFileReferenceScope = ExecutionFileReference['scope']
export const fileReferenceIdentity = (reference: ExecutionFileReference): string =>
  `${focusPathKey(reference.path)}:${reference.scope}:${JSON.stringify(reference.focus ?? {})}`
const versionLocalImage = (reference: ExecutionFileReference) => reference.scope === 'object' && reference.focus?.image !== undefined

export function fileFocusReference(file: FocusedWorkbenchFile | undefined, choice: FileReferenceChoice = 'focus', pinned = false): ExecutionFileReference | undefined {
  if (!file) return undefined
  const focus = file.focus ?? {}, hasRange = Boolean(focus.range || focus.ranges?.length)
  const scope = choice === 'focus' ? focus.shapeIds?.length || focus.image !== undefined ? 'object' : hasRange ? 'range'
    : focus.paragraphId !== undefined || focus.paragraph !== undefined ? 'paragraph' : focus.page !== undefined ? 'page' : focus.sheet ? 'sheet' : 'file' : choice
  if (scope === 'object' && !focus.shapeIds?.length && focus.image === undefined || scope === 'page' && focus.page === undefined
    || scope === 'range' && !hasRange || scope === 'sheet' && !focus.sheet
    || scope === 'paragraph' && focus.paragraphId === undefined && focus.paragraph === undefined) return undefined
  const location = scope === 'file' ? undefined : scope === 'page' ? { page: focus.page, ...(focus.part ? { part: focus.part } : {}) }
    : scope === 'sheet' ? { sheet: focus.sheet }
    : scope === 'paragraph' ? { ...(focus.paragraph !== undefined ? { paragraph: focus.paragraph } : {}), ...(focus.paragraphId !== undefined ? { paragraphId: focus.paragraphId } : {}) }
    : structuredClone(focus)
  return { path: file.path, scope, ...(location ? { focus: location } : {}), pinned,
    ...(file.fileVersion ? { fileVersion: file.fileVersion } : {}), ...(file.bindingVersion ? { bindingVersion: file.bindingVersion } : {}) }
}

export function captureFileContext(files: readonly FocusedWorkbenchFile[], pinned: readonly ExecutionFileReference[], removed: ReadonlySet<string>,
  withdrawn?: { file?: ExecutionFileReference }, scope?: FileReferenceChoice): ExecutionFileContext {
  // Image indices are version-local: a fixed or withdrawn image keeps its selection-time
  // version until explicitly reselected. Other pins retain their existing rules.
  const pins = pinned.map(reference => {
    if (versionLocalImage(reference)) return structuredClone(reference)
    const file = files.find(value => focusPathKey(value.path) === focusPathKey(reference.path))
    return { ...structuredClone(reference), ...(file?.fileVersion ? { fileVersion: file.fileVersion } : {}),
      ...(file?.bindingVersion ? { bindingVersion: file.bindingVersion } : {}) }
  })
  const active = files.find(file => file.active && !file.documentId)
  const automatic = withdrawn ? withdrawn.file : fileFocusReference(active, scope)
  if (automatic) {
    const identity = fileReferenceIdentity(automatic)
    if (!removed.has(identity) && !pins.some(pin => fileReferenceIdentity(pin) === identity)) pins.push(automatic)
  }
  // Untitled tabs are referenced by document ID and selection. They have no
  // file binding until the first save, even while another tab is active.
  return { openFiles: structuredClone(files.filter(file => file.path)), references: pins }
}

/** Preparing input can advance file bytes. Refresh versions without changing the target
 * that was visible when Send was clicked, even if the user navigates during the await. */
export function refreshFileContextVersions(captured: ExecutionFileContext, current: readonly FocusedWorkbenchFile[]): ExecutionFileContext {
  const version = (path: string) => {
    const file = current.find(value => focusPathKey(value.path) === focusPathKey(path))
    return { ...(file?.fileVersion ? { fileVersion: file.fileVersion } : {}), ...(file?.bindingVersion ? { bindingVersion: file.bindingVersion } : {}) }
  }
  return { openFiles: captured.openFiles.map(file => {
    const next = { ...structuredClone(file), ...version(file.path) }
    if (file.focus?.image !== undefined && (next.fileVersion !== file.fileVersion || next.bindingVersion !== file.bindingVersion)) delete next.focus
    return next
  }),
    references: captured.references.map(reference => versionLocalImage(reference) ? structuredClone(reference) : ({ ...structuredClone(reference), ...version(reference.path) })) }
}

export function fileReferenceLabel(reference: ExecutionFileReference): string {
  const focus = reference.focus
  if (reference.scope === 'object' && focus?.image !== undefined) return `图片 ${focus.image + 1}${focus.imageName ? ` · ${focus.imageName}` : ''}`
  if (reference.scope === 'object' && focus?.tableCells?.length && focus.page !== undefined) return `第 ${focus.page + 1} 页 · ${pptxTableCellsLabel(focus.tableCells)}`
  if (reference.scope === 'object') return `第 ${focus?.page !== undefined ? focus.page + 1 : '?'} 页 · ${focus?.shapeIds?.length ?? 0} 个对象`
  if (reference.scope === 'page') return `第 ${focus?.page !== undefined ? focus.page + 1 : '?'} 页`
  if (reference.scope === 'range') {
    const address = focus?.ranges?.join('、') ?? focus?.range ?? ''
    return focus?.sheet ? `${focus.sheet}!${address}` : `单元格 ${address}`
  }
  if (reference.scope === 'sheet') return focus?.sheet ? `工作表 · ${focus.sheet}` : '工作表'
  if (reference.scope === 'paragraph') return focus?.paragraph !== undefined ? `第 ${focus.paragraph + 1} 段` : '段落'
  return /\.xlsx$/i.test(reference.path) ? '整个工作簿' : '整个文档'
}

export function fileReferenceLocation(reference: ExecutionFileReference): string {
  const focus = reference.focus
  if (reference.scope === 'object' && focus?.image !== undefined) return `${fileReferenceLabel(reference)}${focus.paragraph !== undefined ? `（第 ${focus.paragraph + 1} 段${focus.part ? `，${focus.part}` : ''}）` : focus.part ? `（${focus.part}）` : ''}`
  if (reference.scope === 'object' && focus?.shapeIds?.length) return `${fileReferenceLabel(reference)}（对象 ID ${focus.shapeIds.join('、')}）`
  if (reference.scope === 'paragraph' && focus?.paragraph === undefined && focus?.paragraphId) return `段落 ${focus.paragraphId}`
  return fileReferenceLabel(reference)
}

export function fileScopeOptions(path: string, current?: FocusedWorkbenchFile) {
  const format = current?.format ?? path.split('.').at(-1)?.toLowerCase()
  const options: { id: ExplicitFileReferenceScope; label: string }[] = [
    { id: 'file', label: format === 'xlsx' ? '整个工作簿' : '整个文档' },
  ]
  if (format === 'pptx') options.push({ id: 'page', label: '当前页' }, { id: 'object', label: '当前对象' })
  if (format === 'xlsx') options.push({ id: 'sheet', label: '当前工作表' }, { id: 'range', label: '所选单元格' })
  if (format === 'docx') {
    if (current?.focus?.page !== undefined) options.push({ id: 'page', label: '当前页' })
    options.push({ id: 'paragraph', label: '当前段落' })
    options.push({ id: 'object', label: '当前图片' })
  }
  return options.map(option => ({ ...option, available: option.id === 'file' || Boolean(fileFocusReference(current, option.id)) }))
}
