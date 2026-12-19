import { createContext, useLayoutEffect, useMemo, useReducer } from 'react'
import type { ExcelTableSource } from '../documentFiles/html/htmlTableFigureSource'
import type { LessonFileTab } from '../lessonWorkspace/controller/useDocumentTabsController'
import { focusPathKey } from './officeFocus'
import { readXlsxLinks, writeXlsxLinks } from './xlsxSourceStorage'

export interface TableLinks<T> {
  get(documentId: string, epoch: string, tableId: string): T | undefined
  remember(documentId: string, epoch: string, tableId: string, value: T): void
  forget(documentId: string, epoch: string, tableId: string): Promise<void>
  storageIssue?: string
}

export const HtmlTableLinks = createContext<TableLinks<ExcelTableSource> | null>(null)

/** Only save a comparison snapshot once its destination is saved. Two copies
 * can legitimately have identical table IDs but different manual edits. */
export function useTableLinks<T>(tabs?: readonly LessonFileTab[], workspace?: string | null,
  kind: 'course' | 'document' = 'document'): TableLinks<T> {
  const session = useMemo(() => ({
    scope: workspace && typeof indexedDB !== 'undefined' ? focusPathKey(workspace) : undefined,
    live: new Map<string, { epoch?: string; tables: Map<string, T> }>(),
    saved: new Map<string, Map<string, T>>(),
    loading: new Set<string>(),
    storageIssue: '',
  }), [workspace, kind])
  const [revision, changed] = useReducer((n: number) => n + 1, 0)
  const { live, saved, loading, scope } = session
  const fileOf = (id: string) => {
    const path = tabs?.find(tab => tab.documentId === id && tab.kind === kind)?.path
    return path ? focusPathKey(path) : undefined
  }
  function unavailable() {
    session.storageIssue = '未能读写本机 Excel 关联。本次编辑仍可继续，重启后请核对来源。'
    changed()
  }
  useLayoutEffect(() => {
    if (!tabs) return
    const open = new Set<string>()
    for (const tab of tabs) {
      const id = tab.documentId
      if (!id || tab.kind !== kind) continue
      open.add(id)
      if (!tab.path || (kind === 'document' && !/\.html?$/i.test(tab.path))) continue
      const path = focusPathKey(tab.path)
      const draft = live.get(id)
      if (draft) {
        if (!tab.dirty && saved.get(path) !== draft.tables) {
          saved.set(path, draft.tables)
          if (scope) void writeXlsxLinks([scope, kind, path], draft.tables).catch(unavailable)
        }
      } else if (saved.has(path)) {
        const tables = saved.get(path)!
        if (tables.size) live.set(id, { tables })
      } else if (scope && !loading.has(path)) {
        loading.add(path)
        void readXlsxLinks<T>([scope, kind, path]).then(tables => {
          if (saved.has(path)) return
          saved.set(path, tables)
          if (tables.size) changed()
        }, unavailable)
      }
    }
    for (const id of live.keys()) if (!open.has(id)) live.delete(id)
  }, [session, tabs, kind, revision])

  function entries(documentId: string, epoch: string) {
    const current = live.get(documentId)
    if (current && (!current.epoch || current.epoch === epoch)) return current.tables
    const path = fileOf(documentId)
    return path ? saved.get(path) : undefined
  }
  return {
    storageIssue: session.storageIssue,
    get: (id, epoch, table) => entries(id, epoch)?.get(table),
    remember(id, epoch, table, value) {
      const tables = new Map(entries(id, epoch)).set(table, value)
      live.set(id, { epoch, tables })
      changed()
    },
    async forget(id, epoch, table) {
      const path = fileOf(id)
      const tables = new Map(entries(id, epoch))
      tables.delete(table)
      if (path && saved.get(path)?.has(table)) {
        const copy = new Map(saved.get(path))
        copy.delete(table)
        if (scope) await writeXlsxLinks([scope, kind, path], copy)
        saved.set(path, copy)
      }
      live.set(id, { epoch, tables })
      changed()
    },
  }
}
