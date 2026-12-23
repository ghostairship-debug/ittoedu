import { DismissibleError } from '../ui/DismissibleError'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { LessonMaterialList, LessonMaterialRead, LessonMaterialRecord, MaterialExtraction } from '../../shared/materialExtraction'
import type { LessonMaterialSelectResult, LessonMaterialPdfInput, LessonMaterialOfficeInput } from '../../shared/lessonMaterialDesktop'
import { extractMaterial } from '../project/materialExtraction'
import { FitRow } from '../ui/FitRow'
import './lessonMaterialBrowser.css'

const fragmentLabels = { text: '正文', table: '表格', formula: '公式原式', image: '图像' }

export interface LessonMaterialBrowserProps {
  /** Change this whenever the active lesson identity changes. */
  targetKey: string
  selections?: { id: string; extractionVersion?: string; fragmentIds: string[] }[]
  onSelect?(record: Pick<LessonMaterialRecord, 'id' | 'extractionVersion'>, fragmentIds: string[]): void
  selectSource(): Promise<LessonMaterialSelectResult>
  list(): Promise<LessonMaterialList>
  importMaterial(input: { title: string; original: Uint8Array; extraction: MaterialExtraction }): Promise<LessonMaterialRecord>
  importPdf?(input: Omit<LessonMaterialPdfInput, 'requestId'>, options: { signal: AbortSignal; onProgress: (page: number, total: number) => void }): Promise<LessonMaterialRecord>
  extractOffice?(input: Omit<LessonMaterialOfficeInput, 'requestId'>, options: { signal: AbortSignal; onProgress: (page: number, total: number) => void }): Promise<MaterialExtraction>
  read(input: { id: string; extractionVersion: string; fragmentIds: string[] }): Promise<LessonMaterialRead>
}
function Images({ assets }: { assets: LessonMaterialRead['assets'] }) {
  const [urls, setUrls] = useState<{ id: string; url: string }[]>([])
  useEffect(() => {
    const next = assets.map(asset => ({ id: asset.id, url: URL.createObjectURL(new Blob([asset.bytes.slice().buffer as ArrayBuffer], { type: asset.mime })) }))
    setUrls(next)
    return () => { for (const item of next) URL.revokeObjectURL(item.url) }
  }, [assets])
  return <>{urls.map(item => <figure key={item.id}><img src={item.url} alt="材料原图或页面图像" /><figcaption>{item.id}</figcaption></figure>)}</>
}
export function LessonMaterialBrowser(props: LessonMaterialBrowserProps) {
  const formatsId = useId()
  const [records, setRecords] = useState<LessonMaterialRecord[]>([])
  const [selected, setSelected] = useState<LessonMaterialRead | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [pdfFrom, setPdfFrom] = useState('1'), [pdfTo, setPdfTo] = useState('')
  const activeImport = useRef<AbortController | null>(null)
  const generation = useRef(0)
  const api = useRef(props); api.current = props
  useEffect(() => {
    const token = ++generation.current
    setRecords([]); setSelected(null); setError(''); setBusy(false); setProgress('')
    void api.current.list().then(next => { if (token === generation.current) { setRecords(next.records); setError(next.diagnostics.map(issue => issue.message).join('；')) } }).catch(reason => { if (token === generation.current) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { generation.current++; activeImport.current?.abort(); activeImport.current = null }
  }, [props.targetKey])
  const run = useCallback(async (action: () => Promise<void>) => {
    const token = generation.current
    setBusy(true); setError('')
    try { await action() }
    catch (reason) {
      if (token === generation.current) setError(previous =>
        [previous, reason instanceof Error ? reason.message : String(reason)].filter(Boolean).join('；'))
    }
    finally { if (token === generation.current) setBusy(false) }
  }, [])
  function addMaterials() {
    const token = generation.current
    const currentApi = api.current
    const controller = new AbortController()
    activeImport.current = controller
    const from = Number(pdfFrom || '1'), to = pdfTo ? Number(pdfTo) : undefined
    void run(async () => {
      try {
        const result = await currentApi.selectSource()
        if (token !== generation.current || controller.signal.aborted) return
        const failures = [...result.failures]
        for (const source of result.sources) {
          if (token !== generation.current || controller.signal.aborted) break
          try {
            const original = source.bytes
            if (source.title.split('.').pop()?.toLowerCase() === 'pdf') {
              if (!Number.isSafeInteger(from) || from < 1 || (to !== undefined && (!Number.isSafeInteger(to) || to < from))) throw new Error('PDF 页范围须为正整数，且结束页不小于起始页')
              if (!currentApi.importPdf) throw new Error('PDF 隔离提取服务不可用，请重新打开应用')
              await currentApi.importPdf({ title: source.title, original, ...(to === undefined ? { fromPage: from } : { pages: { from, to } }) }, {
                signal: controller.signal,
                onProgress: (page, total) => { if (token === generation.current && !controller.signal.aborted) setProgress(`${source.title}：第 ${page} / ${total} 页`) },
              })
            } else {
              const office = /\.(docx|pptx)$/i.test(source.title)
              if (office && !currentApi.extractOffice) throw new Error('Office 材料隔离提取服务不可用，请重新打开应用')
              const extraction = office
                ? await currentApi.extractOffice!({ title: source.title, original }, { signal: controller.signal,
                  onProgress: (page, total) => { if (token === generation.current && !controller.signal.aborted) setProgress(`${source.title}：第 ${page} / ${total} 页`) } })
                : await extractMaterial(original, source.title, { signal: controller.signal })
              if (token !== generation.current || controller.signal.aborted) break
              await currentApi.importMaterial({ title: source.title, original, extraction })
            }
          } catch (reason) {
            if (controller.signal.aborted || token !== generation.current) break
            failures.push({ title: source.title, message: reason instanceof Error ? reason.message : String(reason) })
          }
        }
        if (token !== generation.current) return
        const messages = failures.map(failure => `${failure.title}：${failure.message}`)
        if (controller.signal.aborted) messages.unshift('材料导入已取消；已完成的材料已保留。')
        if (messages.length) setError(messages.join('；'))
        const next = await currentApi.list()
        if (token === generation.current) {
          setRecords(next.records)
          if (next.diagnostics.length) setError([...messages, ...next.diagnostics.map(issue => issue.message)].join('；'))
        }
      } finally {
        if (activeImport.current === controller) activeImport.current = null
        if (token === generation.current) setProgress('')
      }
    })
  }
  function refreshMaterials() {
    const token = generation.current
    void run(async () => {
      const next = await api.current.list()
      if (token !== generation.current) return
      // The checkboxes stay editable while the directory is being read.
      const currentApi = api.current
      // A choice can survive closing the lesson even if its file is gone when it reopens.
      const available = new Set(next.records.map(record => record.id))
      for (const previous of currentApi.selections ?? records) {
        if (available.has(previous.id)) continue
        const removed = previous.extractionVersion === undefined ? records.find(record => record.id === previous.id)
          : { id: previous.id, extractionVersion: previous.extractionVersion }
        if (removed) currentApi.onSelect?.(removed, [])
      }
      setRecords(next.records); setSelected(null); setError(next.diagnostics.map(issue => issue.message).join('；'))
    })
  }
  const previewFragment = useCallback((record: LessonMaterialRecord, id: string) => {
    const token = generation.current, currentApi = api.current
    void run(async () => {
      const next = await currentApi.read({ id: record.id, extractionVersion: record.extractionVersion, fragmentIds: [id] })
      if (token === generation.current) setSelected(next)
    })
  }, [run])

  const currentRecord = selected && records.find(record => record.id === selected.materialId && record.extractionVersion === selected.extractionVersion)
  const materialList = useMemo(() => {
    const selections = new Map(props.selections?.map(item => [item.id, item]))
    return (
        <div className="lesson-material-list">
          {records.map(record => {
            const selection = selections.get(record.id)
            const outdated = selection?.extractionVersion !== undefined && selection.extractionVersion !== record.extractionVersion
            const selectedFragments = outdated ? [] : selection?.fragmentIds ?? []
            const selectedIds = new Set(selectedFragments)
            const allSelected = record.fragments.length > 0 && record.fragments.every(fragment => selectedIds.has(fragment.id))
            return <article key={record.id}>
              <header>
                <h3>{record.title}</h3>
                <p>{record.fragments.length} 个可查看片段 · {record.assets.length} 份图像</p>
                {outdated && <p role="status">材料提取内容已更新，请重新选择用于创作的片段。</p>}
                {props.onSelect && <label>
                  <input type="checkbox" checked={allSelected} ref={node => { if (node) node.indeterminate = selectedFragments.length > 0 && !allSelected }}
                    onChange={event => props.onSelect?.(record, event.target.checked ? record.fragments.map(fragment => fragment.id) : [])} />
                  用于本课例创作（整份材料）
                </label>}
              </header>
              {record.gaps.length > 0 && <details>
                <summary>有 {record.gaps.length} 项内容需要复核</summary>
                <ul>{record.gaps.map((gap, index) => <li key={index}>{gap.locator.page ? `第 ${gap.locator.page} 页：` : ''}{gap.reason}</li>)}</ul>
              </details>}
              <ul className="lesson-material-fragments">
                {record.fragments.map((fragment, index) => {
                  const viewing = currentRecord === record && selected?.fragments.some(item => item.id === fragment.id)
                  const source = (fragment.locator.page ? `第 ${fragment.locator.page} 页 · ` : '') + fragmentLabels[fragment.kind]
                  const excerpt = fragment.text?.slice(0, 60)
                  return <li key={fragment.id}>
                    {props.onSelect && <label>
                      <input type="checkbox" checked={selectedIds.has(fragment.id)}
                        onChange={event => props.onSelect?.(record, event.target.checked ? [...selectedFragments, fragment.id] : selectedFragments.filter(id => id !== fragment.id))} />
                      采用片段 {index + 1}
                    </label>}
                    <button type="button" disabled={busy} aria-current={viewing ? 'true' : undefined}
                      aria-label={excerpt ? `${source}：${excerpt}` : source} onClick={() => previewFragment(record, fragment.id)}>
                      <strong>{source}</strong>
                      {excerpt && <span>{excerpt}</span>}
                    </button>
                  </li>
                })}
              </ul>
            </article>
          })}
        </div>
    )
  }, [records, props.selections, props.onSelect, busy, selected, currentRecord, previewFragment])
  const description = '添加教材、教案或课件，查看提取的正文、图示与出处。材料独立保存在当前课例。'
  return <section aria-label="课例材料" className="lesson-material-browser">
    <FitRow className="lesson-material-toolbar">
      <h2>课例材料</h2>
      <span>{records.length} 份</span>
      <span className="lesson-material-formats" id={formatsId}>PDF / DOCX / PPTX / 文本 / 图片，可多选</span>
      <button type="button" className="lesson-material-add" aria-describedby={formatsId} disabled={busy} onClick={addMaterials}>添加材料</button>
      <button type="button" disabled={busy} onClick={refreshMaterials}>刷新材料</button>
      {busy && activeImport.current && <button type="button" onClick={() => activeImport.current?.abort()}>取消导入</button>}
    </FitRow>
    <FitRow className="lesson-material-range">
      <label>PDF 起始页 <input aria-label="PDF 起始页" type="number" min="1" value={pdfFrom} disabled={busy} onChange={event => setPdfFrom(event.target.value)} /></label>
      <label>结束页（留空至末页） <input aria-label="PDF 结束页" type="number" min="1" value={pdfTo} disabled={busy} onChange={event => setPdfTo(event.target.value)} /></label>
    </FitRow>
    {busy && <p role="status">{progress || '正在读取材料…'}</p>}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {!records.length
      ? !busy && <div className="lesson-material-empty"><h3>当前课例尚未添加材料。</h3><p>{description}</p></div>
      : <div className="lesson-material-layout">
        {materialList}
        <article className="lesson-material-preview" aria-label="材料片段内容" key={JSON.stringify([selected?.materialId, selected?.fragments[0]?.id])}>
          <header><h3>片段内容与出处</h3>{currentRecord && <p>{currentRecord.title}</p>}</header>
          {selected ? <>
            {selected.fragments.map(fragment => <section key={fragment.id}>
              <p>{fragment.locator.part}{fragment.locator.page ? ` · 第 ${fragment.locator.page} 页` : ''}{fragment.locator.paragraph ? ` · 片段 ${fragment.locator.paragraph}` : ''}</p>
              {fragment.text && <pre>{fragment.text}</pre>}
            </section>)}
            <Images assets={selected.assets} />
          </> : <div className="lesson-material-help">
            <p>点击左侧片段查看内容和出处。{props.onSelect && '勾选后才会用于本课例创作。'}</p>
            <p>{description}</p>
          </div>}
        </article>
      </div>}
  </section>
}
