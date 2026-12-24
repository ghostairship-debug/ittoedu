import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { sourceUsages } from '../../core/v2/glxSourceUsage'
import { publicReadings } from '../../core/delivery/workbook'
import { referencedSources } from '../../shared/html/pageSources'
import { property, scripts, string, syntax, number } from '../../shared/html/programRouteSyntax'
import { parseXlsxSelectionRange, xlsxSelectionContains } from '../../shared/workbench/xlsxSelection'
import { rewriteXlsxReferences } from '../../shared/workbench/xlsxReferenceSyntax'
import type { Worksheet } from '../../shared/workbench/xlsxProductivity'
import type { GlxSourceEdit, GlxSourcePlacement } from '../../shared/workbench/glxDesktop'
import './glxSharedEdit.css'

export type { GlxSourcePlacement }
type Scope = 'one' | 'all'
type Request = { key: string; count: number; allDisabled: boolean; locations?: string[] }

/** Ask on the first actual content change, after a placement has been identified. */
export function useGlxSharedEdit(path: string, count: number, blockId?: string, allDisabled = false) {
  const decision = useRef<Scope | undefined>(undefined)
  const pending = useRef<{ key: string; result: Promise<Scope | undefined>; resolve: (scope?: Scope) => void } | undefined>(undefined)
  const [open, setOpen] = useState<Request>()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    setOpen(undefined)
    return () => {
      decision.current = undefined
      pending.current?.resolve()
      pending.current = undefined
    }
  }, [path, blockId, count, allDisabled])
  useLayoutEffect(() => {
    const el = dialog.current
    if (open && el) { el.showModal(); return () => el.close() }
  }, [open])
  const ask = async (request: Request) => {
    if (pending.current && pending.current.key !== request.key) throw new Error('请先完成上一次范围选择。')
    if (!pending.current) {
      let resolve!: (scope?: Scope) => void
      const result = new Promise<Scope | undefined>(done => { resolve = done })
      pending.current = { key: request.key, result, resolve }
      setOpen(request)
    }
    return pending.current.result
  }
  const choose = async () => {
    if (!blockId || count < 2) return 'all' as const
    return decision.current ?? ask({ key: blockId, count, allDisabled })
  }
  const finish = (scope?: Scope) => {
    pending.current?.resolve(scope)
    pending.current = undefined
    setOpen(undefined)
  }
  const prompt = open && <dialog className="glx-shared-edit" ref={dialog} aria-label="选择修改范围"
    onCancel={e => { e.preventDefault(); finish() }} onKeyDown={e => e.stopPropagation()}>
    <strong>这份原件在 {open.count} 处使用</strong>
    {open.locations && <ul>{open.locations.map((label, i) => <li key={i}>{label}</li>)}</ul>}
    <p>只改此处会原地分离，位置和大小不变。{open.allDisabled ? '有引用已锁定，无法修改全部。' : '同步修改会更新所有引用。'}</p>
    <div>
      <button type="button" onClick={() => finish()}>取消</button>
      <button type="button" disabled={open.allDisabled} onClick={() => finish('all')}>{open.locations ? '同步改' : '修改全部'} {open.count} 处</button>
      <button type="button" className="glx-primary" onClick={() => finish('one')}>只改此处</button>
    </div>
  </dialog>
  return { choose, prompt, ask, confirm: (scope: Scope) => { decision.current = scope } }
}

/** Inline ownership comes from the actual hit, even after blur cleared the selection. */
export function useGlxSharedSource(project?: ProjectData) {
  const { ask, prompt } = useGlxSharedEdit(project?.manifest.projectId ?? '', 0)
  async function choose(placement: GlxSourcePlacement, path: string): Promise<GlxSourceEdit> {
    if (!project) throw new Error('工程已关闭。')
    const uses = sourceUsages(project, path, placement.pageId)
    if (uses.length < 2) return { ...placement, scope: 'all' }
    const scope = await ask({
      key: JSON.stringify([placement.pageId, placement.blockId, placement.path, path]),
      count: uses.length, allDisabled: uses.some(item => item.locked),
      locations: uses.map(item => item.label + (item.locked ? '（已锁定）' : '')),
    })
    if (!scope) throw new Error('已取消修改范围选择。')
    return { ...placement, scope }
  }
  return { choose, prompt }
}

type UsageProps = { project: ProjectData; path: string }

export function GlxSharedUsage({ project, path, expanded }: UsageProps & { expanded?: boolean }) {
  const locations = useMemo(() => sourceUsages(project, path).map(item => item.label), [project, path])
  if (locations.length < 2) return null
  return <details className="glx-source-usage" key={path} onMouseDown={e => e.preventDefault()}>
    <summary title={locations.join('\n')}>{expanded ? '修改原件将影响' : '共享'} {locations.length} 处</summary>
    <ul>{locations.map((label, i) => <li key={i}>{label}</li>)}</ul>
  </details>
}

/** Start at the selected input and follow A1 references through formula cells. */
function affectedCells(sheets: Worksheet[], sheet?: string, cell?: string) {
  if (!sheet || !cell) return (name?: string, _field?: string) => !sheet || name === sheet
  const selected = parseXlsxSelectionRange(cell)
  const affected = new Map<string, Set<string>>()
  const formulas = sheets.flatMap(owner => owner.cells.filter(c => c.formula).map(c => {
    const sources: Array<() => boolean> = []
    try {
      rewriteXlsxReferences(c.formula!, 'structure', (range, name) => {
        const src = name || owner.name
        const area = parseXlsxSelectionRange(range.source.replace(/\s/g, ''))
        sources.push(() => src === sheet && selected.first.row <= area.last.row && selected.last.row >= area.first.row &&
          selected.first.column <= area.last.column && selected.last.column >= area.first.column ||
          [...affected.get(src) ?? []].some(addr => xlsxSelectionContains([area], addr)))
        return range.source
      })
    } catch { /* Only resolved A1 dependencies can be reported. */ }
    return { name: owner.name, cell: c.cell, sources }
  }))
  let changed = true
  while (changed) {
    changed = false
    for (const result of formulas) {
      if (affected.get(result.name)?.has(result.cell) || !result.sources.some(matches => matches())) continue
      if (!affected.has(result.name)) affected.set(result.name, new Set())
      affected.get(result.name)!.add(result.cell)
      changed = true
    }
  }
  return (name?: string, field?: string) => !!name && !!field && (name === sheet && xlsxSelectionContains([selected], field) ||
    affected.get(name)?.has(field.replaceAll('$', '').toUpperCase()))
}

/** A public grant may cover every HTML file. List only those which actually
 * call into this sheet, and mark dynamic cell reads as potential consumers. */
function sheetCalls(source: string, kind: 'html' | 'module') {
  if (!source.includes('workbook')) return []
  return syntax(scripts(source, kind).inputs).nodes.flatMap(node => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return []
    const member = node.callee, sheet = member.object
    if (property(member.property, member.computed) !== 'cell' || sheet.type !== 'CallExpression' ||
        sheet.callee.type !== 'MemberExpression' || property(sheet.callee.property, sheet.callee.computed) !== 'sheet') return []
    const owner = sheet.callee.object
    if (!(owner.type === 'Identifier' && owner.name === 'workbook' ||
      owner.type === 'MemberExpression' && property(owner.property, owner.computed) === 'workbook')) return []
    return [{ name: string(sheet.arguments[0]), occurrence: number(sheet.arguments[1]) ?? 0, cell: string(node.arguments[0]) }]
  })
}

/** The field use belongs to the output original, which can itself be placed many times. */
export function GlxWorkbookUsage({ project, path, sheet, cell, sheets }: UsageProps & { sheet?: string; cell?: string; sheets?: Worksheet[] }) {
  const readers = useMemo(() => {
    const entries = [...new Set([...project.deck.pages, ...project.canvas.blocks].map(p => p.path))]
    return entries.flatMap(entry => {
      const source = project.files[entry]
      if (!/\.html?$/i.test(entry) || typeof source !== 'string') return []
      const views = publicReadings(project, entry).filter(view => view.path === path)
      if (!views.length) return []
      const linked = referencedSources(source, entry, name => typeof project.files[name] === 'string' ? project.files[name] : undefined)
      const calls = sheetCalls(source, 'html')
      for (const file of linked.files) if (file.script) calls.push(...sheetCalls(file.text, 'module'))
      return views.map(view => ({ entry, view, calls: calls.filter(c => c.name === view.name && c.occurrence === view.occurrence) }))
    })
  }, [project, path])
  const uses = useMemo(() => {
    const places = new Map<string, string[]>()
    const labels = new Set<string>()
    const matches = affectedCells(sheets ?? [], sheet, cell)
    function add(target: string, suffix = '') {
      if (!places.has(target)) places.set(target, sourceUsages(project, target).map(item => item.label))
      const locations = places.get(target)!
      for (const label of locations.length ? locations : ['未放置']) labels.add(target + ' · ' + label + suffix)
    }
    for (const { from, to } of project.bindings.links) {
      if (from.path !== path || !matches(from.sheet, from.field)) continue
      add(to.path)
    }
    for (const { entry, view, calls } of readers) {
      const available = view.publicCells.filter(v => !v.frozen).flatMap(v => v.cells.filter(c => matches(view.sheet, c)).map(c => v.aliases?.[c] ?? c))
      if (calls.some(c => c.cell && available.includes(c.cell))) add(entry)
      else if (available.length && calls.some(c => !c.cell)) add(entry, '（动态取格）')
    }
    return [...labels]
  }, [project, path, sheet, cell, sheets, readers])
  if (!uses.length) return null
  return <details className="glx-workbook-usage">
    <summary title={uses.join('\n')}>{sheet && cell ? sheet + '!' + cell : '当前工作簿'} 联动 {uses.length} 处　{uses.join('、')}</summary>
    <ul>{uses.map(name => <li key={name}>{name}</li>)}</ul>
  </details>
}
