import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { programReadingKey, recordReadings } from '../../core/v2/guolingLinkageTargets'
import { programListsAt } from '../../shared/html/programDataRows'
import { exceedsScriptBudget, hasLargeScript } from '../../shared/html/programRouteSyntax'
import type { ProgramRoutes } from '../../shared/html/programRoutes'
import { editProgramStructure, type ProgramStructureEdit } from '../../shared/html/programStructure'
import { ProgramStructureEditors, type ProgramSection } from '../ui/ProgramStructureEditors'
import type { GlxBindingSeed } from './GlxBindingsDialog'

export type GlxProgramInput = { prepare(): string | undefined; accepted(): void }

/** The same script fields, conditions and references used by standalone HTML.
 * Only the GLX source tab knows whether its current revision can be written. */
export function GlxProgramFields({ source, html, program, blocked, commit, issue, onPending, input, project, path, onBindings, range }: {
  source: string
  project?: ProjectData
  path: string
  onBindings?(seed: GlxBindingSeed): void
  html: boolean
  program?: ProgramRoutes
  blocked: boolean
  commit(next: string): Promise<boolean>
  issue(message: string): void
  onPending(pending: boolean): void
  input: { current: GlxProgramInput | undefined }
  range?: { from: number; to: number }
}) {
  const [opened, setOpened] = useState(false)
  const kind = html ? 'html' : 'module'
  const panel = useRef<HTMLDetailsElement>(null)
  const request = useMemo(() => range && { range, source }, [range])
  const address = request?.source === source ? request.range : undefined
  // Ordinary search navigation must not force a full parse of a bundle
  // already deferred by interactive discovery. Opening the form still can.
  const requested = useMemo(() => !!address && address.from < address.to &&
    !(html ? hasLargeScript(source) : exceedsScriptBudget(source)), [address,source,html])
  const analyze = opened || requested
  const { lists, target } = useMemo(() => analyze ? programListsAt(source, program?.name, kind, address) : { lists: [], target:undefined },
    [analyze, source, program, kind, address])
  useLayoutEffect(() => {
    if (target && panel.current) {
      panel.current.open = true
      setOpened(true)
    }
  }, [target])
  const canBind = !!onBindings && !!project && lists.length > 0 &&
    (project.bindings.links.some(link => link.to.path === path) || Object.keys(project.files).some(name => /\.xlsx$/i.test(name)))
  // Resolve the same unique record addresses as the existing GLX data dialog.
  // Equal display values, row positions and plain branches are never addresses.
  const targets = useMemo(() => canBind ? new Set(recordReadings(path, source).map(row => row.key)) : undefined,
    [canBind, source, path])
  async function change(edit: ProgramStructureEdit) {
    try {
      const next = editProgramStructure(source, edit, kind)
      if (next === undefined) {
        issue('这处程序字段已变化，请重新选择。')
        return false
      }
      return await commit(next)
    } catch (error) {
      issue(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  const sections: ProgramSection[] = []
  function stage(edit: ProgramStructureEdit, accepted: () => void) {
    const value = { prepare: () => editProgramStructure(source, edit, kind), accepted }
    input.current = value
    return () => { if (input.current === value) input.current = undefined }
  }
  if (program) sections.push({ key: 'program', html: source, routes: program, change, stage })
  for (const list of lists) sections.push({ key: 'data:' + list.key, html: source, list, change, stage,
    target: target?.group === list.key ? target : undefined,
    binding(id, field) {
      if (!targets || !project || !onBindings) return
      const key = programReadingKey(list.name + ' · ' + id, field)
      if (!targets.has(key)) return
      const link = project.bindings.links.find(({ to }) => to.path === path && to.field === key)
      return { origin: link && (link.from.sheet ?? link.from.path) + '!' + link.from.field,
        open: () => onBindings({ targetPath: path, targetField: key }) }
    },
  })
  return <details ref={panel} className="glx-program-fields" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary>程序字段与条件</summary>
    {opened && <>
      <ProgramStructureEditors sources={sections} blocked={blocked} onIssue={issue} onPending={onPending} />
      {!sections.length && <small>未找到可直接修改的程序页面、条件或数据列表。</small>}
    </>}
  </details>
}
