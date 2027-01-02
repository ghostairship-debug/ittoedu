import { randomUUID } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { studioLevels } from '../../shared/workbench/studioPlan'
import { workflowLibraryDraftSchema, type WorkflowLibraryDraft, type WorkflowLibraryItem,
  type WorkflowLibraryVersion, type WorkflowLibraryAPI } from '../../shared/workbench/workflowLibrary'
import { DesktopOperationError } from '../errors'

// Built-ins are opt-in, just like private recipes. Only personal copies and stars live in SQLite.
const presets = [
  ['none', '快速创作', '直接创作并保存可编辑网页', '需求明确，先拿到可用初稿', '只读参考输入，不看成稿画面'],
  ['single', '成稿核查一次', '交稿后集中核查画面', '需要核对布局或关键时刻', '集中查看一次成稿画面'],
  ['multi', '边做边看', '分步制作，按需复看修改效果', '需要反复调整视觉或交互', '可按需多次查看当前稿'],
] as const
function builtins(): WorkflowLibraryItem[] {
  return presets.map(([observation, name, summary, whenToUse, view]) => ({
    id: 'builtin:' + observation, revision: 1, updatedAt: 0, builtin: true,
    summary, whenToUse, observation: view, input: '创作要求，可附参考材料', output: '可编辑 HTML',
    aliases: [], inputs: [], outputs: ['nauthor'], enabled: false, favorite: false, replaceBrief: true,
    plan: { name, brief: '', nodes: [{ id: 'nauthor', kind: 'html', label: '网页原稿', needs: [], deliver: true,
      task: '根据共同要求制作完整的可编辑 HTML，完成时交稿。',
      author: { action: 'create', mode: 'html', observation, memory: 'work' } }] },
  }))
}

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

  /** Check availability without decoding definitions for continuations and edits. */
  hasEnabled(workspaceId: string): Promise<boolean> {
    return this.open(db => !!db.prepare('SELECT 1 FROM library WHERE workspace=? AND enabled=1 LIMIT 1').get(workspaceId), { empty: false })
  }

  enabled(workspaceId: string) { return this.readItems(workspaceId, true) }
  list(workspaceId: string, includeBuiltins = false) { return this.readItems(workspaceId, false, includeBuiltins) }

  private readItems(workspaceId: string, enabledOnly: boolean, includeBuiltins = false): Promise<WorkflowLibraryItem[]> {
    const factory = includeBuiltins ? builtins() : []
    return this.open(db => {
      const items: WorkflowLibraryItem[] = []
      for (const row of db.prepare('SELECT * FROM library WHERE workspace=? AND (?=0 OR enabled=1) ORDER BY updatedAt DESC')
        .all(workspaceId, Number(enabledOnly))) {
        if (!String(row.id).startsWith('builtin:')) items.push(decode(row))
        else {
          const item = factory.find(item => item.id === row.id)
          if (item) item.favorite = true
        }
      }
      return [...items, ...factory]
    }, { empty: factory })
  }

  save(workspaceId: string, value: WorkflowLibraryDraft, previous?: WorkflowLibraryVersion): Promise<WorkflowLibraryItem> {
    const draft = workflowLibraryDraftSchema.parse(value)
    // A saved URL or task may still be a placeholder. Compile after binding the invocation.
    studioLevels(draft.plan.nodes)
    const ids = new Set(draft.plan.nodes.map(node => node.id))
    if (draft.outputs.some(id => !ids.has(id)) || draft.inputs.some(input => input.targets.some(id => !ids.has(id))))
      throw new DesktopOperationError('workflow-ports', '无法保存工作流', '连接的输入或输出节点已不存在。', '请重新选择要保存的节点。')
    return this.open(db => {
      const original = previous && builtins().find(item => item.id === previous!.id)
      if (original) {
        const { builtin, id, updatedAt, revision, favorite, ...definition } = original
        if (isDeepStrictEqual({ ...draft, favorite }, { ...definition, favorite })) {
          if (draft.favorite) db.prepare('INSERT OR IGNORE INTO library VALUES (?, ?, 1, 0, 0, ?)').run(workspaceId, id, '{}')
          else db.prepare('DELETE FROM library WHERE workspace=? AND id=?').run(workspaceId, id)
          return { ...original, favorite: draft.favorite }
        }
        draft.forkedFrom = id
        previous = undefined
      }
      if (!previous && draft.forkedFrom && builtins().some(row => row.id === draft.forkedFrom && row.plan.name === draft.plan.name))
        draft.plan.name += ' · 我的'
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
