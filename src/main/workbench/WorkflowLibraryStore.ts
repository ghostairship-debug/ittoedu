import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { studioLevels } from '../../shared/workbench/studioPlan'
import { workflowLibraryDraftSchema, type WorkflowLibraryDraft, type WorkflowLibraryItem,
  type WorkflowLibraryVersion, type WorkflowLibraryAPI } from '../../shared/workbench/workflowLibrary'
import { DesktopOperationError } from '../errors'

const conflict = () => new DesktopOperationError('workflow-changed', '工作流已变化',
  '其他操作已经更新或删除了这份工作流。', '请重新打开流程库后核对，当前画布保留。')

function decode(row: Record<string, SQLOutputValue>): WorkflowLibraryItem {
  const draft = workflowLibraryDraftSchema.parse({ ...JSON.parse(String(row.body)), enabled: !!row.enabled })
  return { ...draft, id: String(row.id), revision: Number(row.revision), updatedAt: Number(row.updatedAt) }
}

/** Only versions explicitly saved for reuse live here. Running graphs own their frozen copies. */
export class WorkflowLibraryStore implements WorkflowLibraryAPI {
  private readonly file: string
  constructor(directory: string) { this.file = path.join(directory, 'workflow-library.sqlite') }

  private async open<T>(use: (db: DatabaseSync) => T, read?: { empty: T }): Promise<T> {
    if (read && !existsSync(this.file)) return read.empty
    const { DatabaseSync } = await import('node:sqlite')
    if (!read) await fs.mkdir(path.dirname(this.file), { recursive: true })
    const db = new DatabaseSync(this.file, { readOnly: !!read })
    try {
      if (!read) db.exec(`CREATE TABLE IF NOT EXISTS library (
        workspace TEXT, id TEXT, revision INTEGER, updatedAt INTEGER, enabled INTEGER, body TEXT,
        PRIMARY KEY (workspace, id))`)
      return use(db)
    } finally { db.close() }
  }

  /** Ordinary chat only needs a presence bit, not the names or bodies of hundreds of graphs. */
  hasEnabled(workspaceId: string): Promise<boolean> {
    return this.open(db => !!db.prepare('SELECT 1 FROM library WHERE workspace=? AND enabled=1 LIMIT 1').get(workspaceId), { empty: false })
  }

  enabled(workspaceId: string) { return this.list(workspaceId, true) }
  list(workspaceId: string, enabledOnly = false): Promise<WorkflowLibraryItem[]> {
    return this.open(db => db.prepare(
      'SELECT * FROM library WHERE workspace=? AND (?=0 OR enabled=1) ORDER BY updatedAt DESC'
    ).all(workspaceId, Number(enabledOnly)).map(decode), { empty: [] })
  }

  save(workspaceId: string, value: WorkflowLibraryDraft, previous?: WorkflowLibraryVersion): Promise<WorkflowLibraryItem> {
    const draft = workflowLibraryDraftSchema.parse(value)
    // A saved URL or task may still be a placeholder. Compile after binding the invocation.
    studioLevels(draft.plan.nodes)
    const ids = new Set(draft.plan.nodes.map(node => node.id))
    if (draft.outputs.some(id => !ids.has(id)) || draft.inputs.some(input => input.targets.some(id => !ids.has(id))))
      throw new DesktopOperationError('workflow-ports', '无法保存工作流', '连接的输入或输出节点已不存在。', '请重新选择要保存的节点。')
    return this.open(db => {
      const { enabled, ...data } = draft
      const id = previous?.id ?? randomUUID()
      let revision = 1, updatedAt = Date.now()
      if (previous) {
        const row = db.prepare('SELECT * FROM library WHERE workspace=? AND id=?').get(workspaceId, id)
        if (!row) throw conflict()
        const before = decode(row)
        // Favorites and discoverability do not invalidate explicit links to this version.
        const definition = ({ plan, inputs, outputs, replaceBrief }: WorkflowLibraryDraft) => ({ plan, inputs, outputs, replaceBrief: !!replaceBrief })
        revision = before.revision + Number(!isDeepStrictEqual(definition(before), definition(draft)))
        updatedAt = Math.max(updatedAt, before.updatedAt + 1)
        const result = db.prepare(`UPDATE library SET revision=?, updatedAt=?, enabled=?, body=?
          WHERE workspace=? AND id=? AND revision=? AND updatedAt=?`)
          .run(revision, updatedAt, Number(enabled), JSON.stringify(data), workspaceId, id, previous.revision, previous.updatedAt ?? before.updatedAt)
        if (!result.changes) throw conflict()
      } else {
        db.prepare('INSERT INTO library VALUES (?, ?, ?, ?, ?, ?)').run(workspaceId, id, revision, updatedAt, Number(enabled), JSON.stringify(data))
      }
      return { ...draft, id, revision, updatedAt }
    })
  }

  async remove(workspaceId: string, { id, revision, updatedAt }: WorkflowLibraryVersion): Promise<void> {
    await this.open(db => {
      if (!db.prepare('DELETE FROM library WHERE workspace=? AND id=? AND revision=? AND updatedAt=COALESCE(?, updatedAt)')
        .run(workspaceId, id, revision, updatedAt ?? null).changes) throw conflict()
    })
  }
}
