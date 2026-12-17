import { useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { planProgramWorkbook, planWorkbookUnbinding } from '../../core/course/embeddedWorkbook'
import { componentIsLocked, type ComponentInstance, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { splitWorkbookAddress } from '../../shared/workbench/workbookRuntime'
import { commitEmbeddedEdits } from '../composition/embeddedOffice'
import type { captureOfficePlacement } from '../composition/XlsxCourseTables'
import { readWorkbookBytes, useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { ProgramSettings, type EmbeddedWorkbookContext } from '../ui/properties/EmbeddedWorkbookProperties'

type Book = { source: { assetId: string } | { name: string; bytes: Uint8Array }; name: string; sheets: Worksheet[] }

/** A continuous program has no table frame. Offer the same cell selection and
 * history as the table inspector, including pre-existing shared workbooks. */
export function ProgramWorkbookSettings({ instance, project, disabled, capture, pending, onApplied }: {
  instance: ComponentInstance; project: CourseProjectV10; disabled: boolean
  capture(): Pick<ReturnType<typeof captureOfficePlacement>, 'kernel' | 'target'>
  pending(text: string): void; onApplied(text: string): Promise<void>
}) {
  const input = useRef<HTMLInputElement>(null)
  const { workbookTabs } = useWorkspaceMediaSource()
  const [book, setBook] = useState<Book>()
  const [issue, report] = useState('')
  const binding = instance.authoring?.workbookProgram
  const current = binding && project.assets[binding.assetId]
  const readSheets = binding && new Set([...binding.read, ...(binding.input ? [binding.input] : [])]
    .map(ref => splitWorkbookAddress(ref, binding.sheet).sheet))
  const books = Object.values(project.assets).filter(asset => asset.workbookVersion)
  const locked = componentIsLocked(project, instance.id)
  async function choose(file: string | File) {
    report(''); setBook(undefined)
    if (!file) return
    pending('正在读取工作簿…')
    try {
      const { target } = capture()
      const source = typeof file === 'string' ? { assetId: file } : { name: file.name, bytes: await readWorkbookBytes(file, workbookTabs) }
      const id = typeof file === 'string' ? file : 'xlsx_' + nanoid()
      const name = typeof file === 'string' ? target.project.assets[id]?.filename ?? '工作簿.xlsx' : file.name
      const bytes = 'bytes' in source ? source.bytes : target.resources.assets[id]
      if (!bytes) throw new Error('工作簿已移除，请重新选择。')
      const { snapshot } = await window.desktopAPI.embeddedWorkbook!({ id, name, bytes })
      const sheets = snapshot.inspection.sheets.filter(sheet => !sheet.state)
      if (!sheets.length) throw new Error('工作簿中没有可选的可见工作表。')
      setBook({ source, name, sheets })
    } catch (error) { report(error instanceof Error ? error.message : String(error)) }
    finally { pending('') }
  }
  const bind: EmbeddedWorkbookContext['bind'] = async (id, selection, read) => {
    if (!book || disabled) return
    const { kernel, target } = capture(), { source } = book
    if (componentIsLocked(target.project, id)) throw new Error('请先解锁这段网页程序。')
    pending('正在更新工作簿联动…')
    try {
      const edits = selection ? await planProgramWorkbook(target, source, id, selection, read, window.desktopAPI.embeddedWorkbook!)
        : planWorkbookUnbinding(target, id, id)
      await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits, 'assetId' in source ? [['assets', source.assetId]] : [])
      setBook(undefined)
      await onApplied(selection ? '已向网页开放「' + book.name + '」的所选读数。可在工程原件中编辑工作簿。'
        : '已解除联动。网页保留本次读数快照。')
    } finally { pending('') }
  }
  const assetId = book && 'assetId' in book.source ? book.source.assetId : ''
  return <details className="controller-property-details"
    onToggle={e => { if (e.currentTarget.open && current && !book && !disabled && !locked) void choose(current.id) }}>
    <summary>网页读取 Excel{current && ' · ' + current.filename}
      {readSheets && readSheets.size > 1 && ' · ' + readSheets.size + ' 张表'}</summary>
    <fieldset disabled={disabled || locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <p className="property-hint">{locked ? '请先解锁这段网页程序。' :
        '整本表保存在工程中。只有选定的读数和试算结果会交给读者。网页需在脚本中读取这些值，原有文案保持不变。'}</p>
      {current && binding && <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
        当前主表「{binding.sheet}」{binding.read.length > 0 && '，已开放 ' + binding.read.join('、')}
        {binding.input && '，试算 ' + binding.input + ' → ' + binding.range}。
      </p>}
      {!!books.length && <label className="form-field">工程内工作簿
        <select className="form-input" value={assetId} onChange={e => void choose(e.target.value)}>
          <option value="">选择共享原件</option>
          {books.map((asset, i) => <option key={asset.id} value={asset.id}>{i + 1} · {asset.filename}</option>)}
        </select>
      </label>}
      <button type="button" onClick={() => input.current?.click()}>从 XLSX 文件嵌入</button>
      <input type="file" hidden ref={input} aria-label="选择网页读取的 XLSX" accept=".xlsx"
        onChange={e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void choose(file)
        }} />
      {issue && <p role="alert">{issue}</p>}
      {book && <>
        {!assetId && <p>将嵌入「{book.name}」的副本，外部文件保持原样。</p>}
        <ProgramSettings key={assetId} context={{ bind, view: { assetId, sheet: book.sheets[0].name, range: '' } }}
          sheets={book.sheets} program={{ id: instance.id, name: instance.name ?? '网页', binding,
            snapshot: !!instance.authoring?.workbookSnapshot, locked }} />
      </>}
    </fieldset>
  </details>
}
