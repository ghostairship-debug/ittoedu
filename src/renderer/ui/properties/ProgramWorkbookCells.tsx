import { useEffect, useEffectEvent, useId, useState } from 'react'
import type { linkedWorkbookCells, workbookCellContext } from '../../course/programCellReadings'
import { OfficeSession, originalWorkbookTarget } from '../workspaces/EmbeddedOfficeEditor'

export interface ProgramWorkbookLookup {
  documentId: string
  cells: ReturnType<typeof linkedWorkbookCells>
  context(assetId: string, version: string): Promise<ReturnType<typeof workbookCellContext> | undefined>
}

export function ProgramWorkbookCells({ documentId, cells, context, matched }: ProgramWorkbookLookup & { matched?: boolean }) {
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
  return <>
    {!!cells.length && window.desktopAPI?.embeddedWorkbook && <>
      <p className="property-hint">{matched ? '原表同值仅供查找，请核对行列后修改。' : '本程序引用的原表数据。按行列标题选择要修改的单元格。'}</p>
      <div style={{ maxHeight: '12rem', overflow: 'auto' }}>
        {cells.map(({ assetId, current, address, value }, i) => {
          const hint = hints?.sources === sources ? hints.values.get(assetId)?.(current) : undefined
          return <div key={assetId + ':' + address}>
            <button type="button" className="secondary-button" aria-describedby={hint ? prefix + i : undefined}
              onClick={() => {
                try { report(''); openBook(originalWorkbookTarget({ assetId, ...current })) }
                catch (error) { report(error instanceof Error ? error.message : String(error)) }
              }}>编辑原表 · {address}（{String(value)}）</button>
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
