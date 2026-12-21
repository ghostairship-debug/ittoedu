import { useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import { planProgramWorkbook, planWorkbookUnbinding } from '../../core/course/embeddedWorkbook'
import { componentIsLocked, programWorkbooks, type ComponentInstance, type CourseProjectV10 } from '../../shared/contracts/component-platform/project'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import { splitWorkbookAddress, workbookProjectionPath, workbookReadings } from '../../shared/workbench/workbookRuntime'
import { useEditorStore } from '../store/editorStore'
import { workbookDataOrigin } from './programCopyHistory'
import { WorkbookDataCopy } from './WorkbookDataCopy'
import { editEmbeddedWorkbook, workbookFieldNotice } from '../composition/embeddedWorkbook'
import { embeddedEditorBlockReason } from '../ui/workspaces/EmbeddedOfficeEditor'
import type { FileArtifactBinding } from '../../shared/workbench/mediaFiles'
import { commitEmbeddedEdits } from '../composition/embeddedOffice'
import type { captureOfficePlacement } from '../composition/XlsxCourseTables'
import { readWorkbookBytes, useWorkspaceMediaSource } from '../lessonWorkspace/workspaceMediaSourceContext'
import { ProgramSettings, type EmbeddedWorkbookContext } from '../ui/properties/EmbeddedWorkbookProperties'

type Book = { source: { assetId: string } | { name: string; bytes: Uint8Array }; name: string; sheets: Worksheet[]; file: FileArtifactBinding }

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
  const bindings = programWorkbooks(instance.authoring)
  const first = bindings[0]
  const current = first && project.assets[first.assetId]
  const folder = instance.authoring?.programOriginal
  const hasDataFile = folder && !workbookProjectionPath(folder.entry, folder.files.map(file => file.path))
  const readSheets = first && new Set([...first.read, ...(first.input ? [first.input] : [])]
    .map(ref => splitWorkbookAddress(ref, first.sheet).sheet))
  const books = Object.values(project.assets).filter(asset => asset.workbookVersion)
  const assetId = book && 'assetId' in book.source ? book.source.assetId : ''
  const binding = book ? bindings.find(item => item.assetId === assetId) : bindings.length === 1 ? first : undefined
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
      setBook({ source, name, sheets, file: snapshot.binding })
    } catch (error) { report(error instanceof Error ? error.message : String(error)) }
    finally { pending('') }
  }
  const bind: EmbeddedWorkbookContext['bind'] = async (id, selection, read, append) => {
    if (!book || disabled) return
    const { kernel, target } = capture(), { source } = book
    if (componentIsLocked(target.project, id)) throw new Error('请先解锁这段网页程序。')
    pending('正在更新工作簿联动…')
    try {
      const edits = selection ? await planProgramWorkbook(target, source, id, selection, read, window.desktopAPI.embeddedWorkbook!, append)
        : planWorkbookUnbinding(target, { assetId }, id)
      await commitEmbeddedEdits(kernel, { ...target, activeStateId: null }, edits, 'assetId' in source ? [['assets', source.assetId]] : [])
      setBook(undefined)
      await onApplied(selection ? '已向网页提供「' + book.name + '」的所选读数。请试运行核对页面数值。在「数据列表」中可为独立字段选择单元格来源。'
        : '已解除「' + book.name + '」的联动。网页保留这本工作簿的读数快照。')
    } finally { pending('') }
  }
  return <details className="controller-property-details"
    onToggle={e => { if (e.currentTarget.open && current && !book && !disabled && !locked) void choose(current.id) }}>
    <summary>向网页提供 Excel 数据{bindings.length > 1 ? ' · ' + bindings.length + ' 本工作簿' : current && ' · ' + current.filename}
      {bindings.length === 1 && readSheets && readSheets.size > 1 && ' · ' + readSheets.size + ' 张表'}</summary>
    <fieldset disabled={disabled || locked} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <p className="property-hint">{locked ? '请先解锁这段网页程序。' :
        '整本表保存在工程中。只有选定的读数和试算结果会交给读者。只有读取这些值的字段才随表更新。若网页有「数据列表」，可在列表中展开记录，为独立字段选择单元格来源。'}</p>
      {!locked && bindings.length > 0 && <p className="property-hint">选中当前工作簿可调整开放范围。另选一本后，可添加或替换联动。</p>}
      {bindings.length > 0 && <p className="property-hint">{hasDataFile
        ? '源码目录已有 workbook.json。网页读取该文件时使用文件里的数据，改表不会改写它。'
        : <>网页可用 <code>fetch('./workbook.json')</code> 读取已开放的数据。另存 JSON 时使用网页里的原地址。</>}</p>}
      {!!books.length && <label className="form-field">工程内工作簿
        <select className="form-input" value={assetId} onChange={e => void choose(e.target.value)}>
          <option value="">选择共享原件</option>
          {books.map((asset, i) => <option key={asset.id} value={asset.id}>
            {i + 1} · {asset.filename}{bindings.some(link => link.assetId === asset.id) && '（已提供读数）'}
          </option>)}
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
      {binding && <p className="property-hint" style={{ overflowWrap: 'anywhere' }}>
        当前主表「{binding.sheet}」{binding.read.length > 0 && '，已开放 ' + binding.read.join('、')}
        {binding.input && '，试算 ' + binding.input + ' → ' + binding.range}。
      </p>}
      {book && <>
        {binding && assetId === binding.assetId && <WorkbookDataCopy key={assetId + book.file.fileVersion}
          readings={workbookReadings(instance.authoring)!} binding={binding} sheets={book.sheets} name={book.name}
          origin={() => workbookDataOrigin(capture().target, instance.id, assetId, useEditorStore.getState().courseView.snapshot)}
          apply={async changes => {
            const { kernel, target } = capture()
            const blocked = embeddedEditorBlockReason(assetId)
            if (blocked) throw new Error(blocked)
            if (project.assets[assetId].workbookVersion !== book.file.fileVersion ||
              target.project.assets[assetId]?.workbookVersion !== book.file.fileVersion)
              throw new Error('表格已变化，请重新选择工作簿并核对。')
            pending('正在更新原表…')
            try {
              const snapshot = await editEmbeddedWorkbook(kernel, { assetId }, book.file, { format: 'xlsx',
                edits: changes.map(({ sheet, cell, value }) => ({ sheet, cell, value })) })
              setBook({ ...book, sheets: snapshot.inspection.sheets.filter(sheet => !sheet.state), file: snapshot.binding })
              await onApplied('已更新「' + book.name + '」中的 ' + changes.length + ' 个原表值，可撤销。外部文件保持原样。' +
                (workbookFieldNotice(snapshot) ?? ''))
            } finally { pending('') }
          }} />}
        {!assetId && <p>将嵌入「{book.name}」的副本，外部文件保持原样。</p>}
        <ProgramSettings key={assetId} context={{ bind, view: { assetId, sheet: book.sheets[0].name, range: '' } }}
          sheets={book.sheets} program={{ id: instance.id, name: instance.name ?? '网页', bindings,
            snapshot: !!instance.authoring?.workbookSnapshot, locked }} />
      </>}
    </fieldset>
  </details>
}
