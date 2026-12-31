import {
  BaseCheckpointSaver, WRITES_IDX_MAP, compareWritesSortKeys, writesSortKey,
  type Checkpoint, type CheckpointListOptions, type CheckpointMetadata, type CheckpointTuple,
  type ChannelVersions, type PendingWrite, type WorkflowDurability,
} from './langGraphRuntime'
import type { ExecutionRunStore } from './ExecutionRunStore'

type Config = Parameters<BaseCheckpointSaver['getTuple']>[0]
type Encoded = [type: string, bytes: string]
interface StoredCheckpoint {
  namespace: string
  id: string
  checkpoint: Encoded
  metadata: Encoded
  parentId?: string
}
interface StoredWrite {
  namespace: string
  checkpointId: string
  taskId: string
  taskPath: string
  index: number
  channel: string
  value: Encoded
}
interface StoredThread {
  schemaVersion: 1
  threadId: string
  definitions?: Array<{ revision: number; digest: string }>
  checkpoints: StoredCheckpoint[]
  writes: StoredWrite[]
}

/** A durable BaseCheckpointSaver adapter, scoped to one existing run owner.
 * Payloads use LangGraph's own serializer; paths, versions, parents and pending
 * writes are not reconstructed from the UI's node-status projection. */
export class RunStoreCheckpointSaver extends BaseCheckpointSaver {
  private loaded?: StoredThread
  private loading?: Promise<StoredThread>
  // Reapply only this invocation's mutations to the durable head. Other savers
  // may have committed sibling namespaces or revisions to the same file.
  private readonly pending: Array<(thread: StoredThread) => void> = []
  private get dirty(): boolean { return this.pending.length > 0 }
  private tail: Promise<void> = Promise.resolve()

  constructor(private readonly store: ExecutionRunStore, private readonly ownerRunId: string,
    private readonly threadId: string, private readonly revision: number,
    private readonly durability: WorkflowDurability = 'sync') {
    super()
    if (!threadId || !Number.isSafeInteger(revision) || revision < 1) throw new Error('Invalid workflow checkpoint identity')
  }
  private document(value: unknown): StoredThread {
    if (value === null) return { schemaVersion: 1, threadId: this.threadId, checkpoints: [], writes: [] }
    const stored = value as StoredThread
    if (!stored || stored.schemaVersion !== 1 || stored.threadId !== this.threadId
      || !Array.isArray(stored.checkpoints) || !Array.isArray(stored.writes)) throw new Error('Invalid workflow checkpoint journal; original preserved')
    return stored
  }
  private async load(): Promise<StoredThread> {
    if (this.loaded) return this.loaded
    this.loading ??= this.store.readWorkflowCheckpoints(this.ownerRunId, this.threadId)
      .then(value => this.loaded = this.document(value)).finally(() => { this.loading = undefined })
    return this.loading
  }
  private enqueue(work: () => Promise<void>): Promise<void> {
    const operation = this.tail.then(work)
    this.tail = operation.catch(() => undefined)
    return operation
  }
  private async publish(changes: Array<(thread: StoredThread) => void>): Promise<void> {
    let committed: StoredThread | undefined
    await this.store.updateWorkflowCheckpoints(this.ownerRunId, this.threadId, current => {
      const thread = this.document(current)
      for (const change of changes) change(thread)
      committed = thread
      return thread
    })
    this.loaded = committed
  }
  private change(apply: (thread: StoredThread) => void): Promise<void> {
    return this.enqueue(async () => {
      if (this.durability === 'sync') return this.publish([apply])
      apply(await this.load())
      this.pending.push(apply)
    })
  }
  flush(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.dirty) return
      await this.publish(this.pending)
      this.pending.length = 0
    })
  }
  bindDefinition(digest: string): Promise<void> {
    return this.change(stored => {
      const definitions = stored.definitions ??= []
      const existing = definitions.find(entry => entry.revision === this.revision)
      if (existing && existing.digest !== digest) throw new Error('Workflow topology changed without a new revision')
      if (!existing) definitions.push({ revision: this.revision, digest })
    })
  }
  private namespace(config: Config): string {
    if (config.configurable?.thread_id !== this.threadId) throw new Error('Workflow checkpoint thread does not match its run owner')
    const namespace: unknown = config.configurable?.checkpoint_ns ?? ''
    if (typeof namespace !== 'string') throw new Error('Invalid workflow checkpoint namespace')
    // A revision is a new compiled topology. LangGraph still receives its own
    // unmodified subgraph namespaces, so getState/interrupt routing keep working.
    return `revision:${this.revision}/${namespace}`
  }
  private config(namespace: string, id: string): Config {
    return { configurable: { thread_id: this.threadId, checkpoint_ns: namespace.slice(`revision:${this.revision}/`.length), checkpoint_id: id } }
  }
  private async encode(value: unknown): Promise<Encoded> {
    const [type, bytes] = await this.serde.dumpsTyped(value)
    return [type, Buffer.from(bytes).toString('base64')]
  }
  private async decode(value: Encoded): Promise<unknown> {
    return this.serde.loadsTyped(value[0], Buffer.from(value[1], 'base64'))
  }
  private async tuple(stored: StoredThread, row: StoredCheckpoint): Promise<CheckpointTuple> {
    const pending = stored.writes.filter(write => write.namespace === row.namespace && write.checkpointId === row.id)
      .sort((a, b) => compareWritesSortKeys(writesSortKey(a.taskPath, a.taskId, a.index), writesSortKey(b.taskPath, b.taskId, b.index)))
    return {
      config: this.config(row.namespace, row.id),
      checkpoint: await this.decode(row.checkpoint) as Checkpoint,
      metadata: await this.decode(row.metadata) as CheckpointMetadata,
      ...(row.parentId ? { parentConfig: this.config(row.namespace, row.parentId) } : {}),
      pendingWrites: await Promise.all(pending.map(async write => [write.taskId, write.channel, await this.decode(write.value)] as [string, string, unknown])),
    }
  }
  async getTuple(config: Config): Promise<CheckpointTuple | undefined> {
    const namespace = this.namespace(config)
    await this.tail
    const stored = await this.load()
    const id: unknown = config.configurable?.checkpoint_id
    const rows = stored.checkpoints.filter(row => row.namespace === namespace && (!id || row.id === id))
    const row = rows.sort((a, b) => a.id < b.id ? 1 : a.id > b.id ? -1 : 0)[0]
    return row ? this.tuple(stored, row) : undefined
  }
  async *list(config: Config, options: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    if (config.configurable?.thread_id !== undefined && config.configurable.thread_id !== this.threadId) return
    await this.tail
    const stored = await this.load()
    const prefix = `revision:${this.revision}/`
    const namespace = config.configurable?.checkpoint_ns
    const before = options.before?.configurable?.checkpoint_id
    let remaining = options.limit ?? Infinity
    const rows = stored.checkpoints.filter(row => row.namespace.startsWith(prefix)
      && (namespace === undefined || row.namespace === `${prefix}${namespace}`)
      && (!config.configurable?.checkpoint_id || row.id === config.configurable.checkpoint_id)
      && (!before || row.id < before))
      .sort((a, b) => a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
    for (const row of rows) {
      if (remaining <= 0) break
      const tuple = await this.tuple(stored, row)
      if (options.filter && !Object.entries(options.filter).every(([key, value]) => (tuple.metadata as Record<string, unknown>)?.[key] === value)) continue
      remaining--
      yield tuple
    }
  }
  async put(config: Config, checkpoint: Checkpoint, metadata: CheckpointMetadata, _newVersions: ChannelVersions): Promise<Config> {
    const namespace = this.namespace(config)
    const [serializedCheckpoint, serializedMetadata] = await Promise.all([this.encode(checkpoint), this.encode(metadata)])
    const row: StoredCheckpoint = { namespace, id: checkpoint.id, checkpoint: serializedCheckpoint, metadata: serializedMetadata,
      ...(config.configurable?.checkpoint_id ? { parentId: config.configurable.checkpoint_id as string } : {}) }
    await this.change(stored => {
      const index = stored.checkpoints.findIndex(candidate => candidate.namespace === namespace && candidate.id === row.id)
      if (index < 0) stored.checkpoints.push(row); else stored.checkpoints[index] = row
    })
    return this.config(namespace, checkpoint.id)
  }
  async putWrites(config: Config, writes: PendingWrite[], taskId: string, taskPath = ''): Promise<void> {
    const namespace = this.namespace(config)
    const checkpointId: unknown = config.configurable?.checkpoint_id
    if (typeof checkpointId !== 'string' || !checkpointId || !taskId) throw new Error('Pending graph writes require checkpoint and task identities')
    const rows: StoredWrite[] = await Promise.all(writes.map(async ([channel, value], index) => ({
      namespace, checkpointId, taskId, taskPath, index: WRITES_IDX_MAP[channel] ?? index, channel, value: await this.encode(value),
    })))
    await this.change(stored => {
      for (const row of rows) {
        const index = stored.writes.findIndex(candidate => candidate.namespace === namespace && candidate.checkpointId === checkpointId
          && candidate.taskId === taskId && candidate.index === row.index)
        // Positive indices are immutable results; reserved negative indices
        // (interrupt/error/resume) follow the upstream saver overwrite contract.
        if (index < 0) stored.writes.push(row)
        else if (row.index < 0) stored.writes[index] = row
      }
    })
  }
  async deleteThread(threadId: string): Promise<void> {
    if (threadId !== this.threadId) throw new Error('Cannot delete another run owner\'s graph thread')
    await this.enqueue(async () => {
      await this.store.deleteWorkflowCheckpoints(this.ownerRunId, threadId)
      this.loaded = undefined
      this.pending.length = 0
    })
  }
}
