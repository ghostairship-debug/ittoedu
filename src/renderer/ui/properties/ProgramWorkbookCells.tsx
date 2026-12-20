import { useEffect, useEffectEvent, useId, useMemo, useState, useSyncExternalStore } from 'react'
import { ColorInput, normalizeOpaqueColor } from '../ColorInput'
import { plotColors } from '../../course/programPlotPaint'
import type { ComponentInstance } from '../../../shared/contracts/component-platform/project'
import { plotCells, plotReadings, programPlot, subscribeProgramPlot } from '../../course/programWorkbookPlot'
import type { linkedWorkbookCells, workbookCellContext } from '../../course/programCellReadings'
import { OfficeSession, originalWorkbookTarget } from '../workspaces/EmbeddedOfficeEditor'

export interface ProgramWorkbookLookup {
  instance?: ComponentInstance
  plotMark?: string
  source?: { html: string; apply(html: string): Promise<void> }
  documentId: string
  cells: ReturnType<typeof linkedWorkbookCells>
  context(assetId: string, version: string): Promise<ReturnType<typeof workbookCellContext> | undefined>
}

export function ProgramWorkbookCells({ documentId, cells, context, matched, instance, plotMark, source }: ProgramWorkbookLookup & { matched?: boolean }) {
  const plot = useSyncExternalStore(subscribeProgramPlot, () => programPlot(instance))
  const [result, setResult] = useState<{ instance: ComponentInstance; mark: string; cells: ProgramWorkbookLookup['cells'] }>()
  const mark = plot?.mark ?? plotMark
  const inspecting = mark ? instance : undefined
  const compare = useEffectEvent(async (owner: ComponentInstance, selected: string, signal: AbortSignal) => {
    const effects = await plotReadings(owner, cells, signal).catch(() => new Map())
    if (signal.aborted) return
    setResult(previous => {
      const prior = previous?.mark === selected && previous.instance.id === owner.id ? previous.cells : undefined
      return { instance: owner, mark: selected, cells: plotCells(selected, effects, cells, prior) }
    })
  })
  useEffect(() => {
    if (!inspecting || !mark) return
    const controller = new AbortController()
    void compare(inspecting, mark, controller.signal)
    return () => controller.abort()
  }, [inspecting, mark])
  const responds = result && result.instance === instance && result.mark === mark ? result.cells : undefined
  const colors = useMemo(() => plot && source ? plotColors(source.html, plot.paints) : [], [plot, source?.html])
  const prefix = useId()
  const books = new Map<string, string>()
  if ((!matched || cells.length > 1) && window.desktopAPI?.embeddedWorkbook) {
    for (const { assetId, version } of cells) if (version) books.set(assetId, version)
  }
  const sources = JSON.stringify([documentId, ...books])
  const [hints, setHints] = useState<{ sources: string; values: Map<string, ReturnType<typeof workbookCellContext>> }>()
  const load = useEffectEvent(async (active: () => boolean) => {
    const values = new Map<string, ReturnType<typeof workbookCellContext>>()
    for (const [id, version] of books) {
      const lookup = await context(id, version).catch(() => undefined)
      if (!active()) return
      if (lookup) values.set(id, lookup)
    }
    if (values.size) setHints({ sources, values })
  })
  useEffect(() => {
    let active = true
    void load(() => active)
    return () => { active = false }
  }, [sources])
  const [book, openBook] = useState<ReturnType<typeof originalWorkbookTarget>>()
  const [issue, report] = useState('')
  function edit({ assetId, current }: ProgramWorkbookLookup['cells'][number]) {
    try { report(''); openBook(originalWorkbookTarget({ assetId, ...current })) }
    catch (error) { report(error instanceof Error ? error.message : String(error)) }
  }
  return <>
    {!!cells.length && window.desktopAPI?.embeddedWorkbook && <>
      {source && colors.map(item => {
        const value = normalizeOpaqueColor(item.value)
        if (!value) return null
        const key = prefix + item.name
        return <div key={key + item.selector}>
          <p className="property-hint">修改样式规则 {item.selector} · 当前匹配 {item.count} 处</p>
          <ColorInput id={key} label={item.label} value={value} onChange={color => source.apply(item.change(color))} />
        </div>
      })}
      {mark && <div style={{ height: '4.6rem', overflow: 'auto' }} aria-live="polite">
        <p className="property-hint">{!responds ? '正在副本中对照原表读数…'
          : responds?.length ? '单格加 1 时，副本里的定位或尺寸样式改变。' : '未找到会改变这里样式的读数。'}</p>
        {responds?.map(cell => {
          const { address } = cell
          const hint = hints?.sources === sources ? hints.values.get(cell.assetId)?.(cell.current) : undefined
          return <button type="button" className="secondary-button" key={address} title={hint}
            onClick={() => edit(cell)}>定位原格 · {address}（{String(cell.value)}）</button>
        })}
      </div>}
      <p className="property-hint">{matched ? '原表同值仅供查找，请核对行列后修改。' : '本程序引用的原表数据。按行列标题选择要修改的单元格。'}</p>
      <div style={{ maxHeight: '12rem', overflow: 'auto' }}>
        {cells.map((cell, i) => {
          const { assetId, current, address, value } = cell
          const hint = hints?.sources === sources ? hints.values.get(assetId)?.(current) : undefined
          return <div key={assetId + ':' + address}>
            <button type="button" className="secondary-button" aria-describedby={hint ? prefix + i : undefined}
              onClick={() => edit(cell)}>编辑原表 · {address}（{String(value)}）</button>
            {books.has(assetId) && <div id={prefix + i} className="property-hint" title={hint}
              style={{ margin: '1px 0 9px', height: '1.6em', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{hint}</div>}
          </div>
        })}
      </div>
      {issue && <p role="alert">{issue}</p>}
    </>}
    {book && <OfficeSession target={book} close={() => openBook(undefined)} />}
  </>
}
