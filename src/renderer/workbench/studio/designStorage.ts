import { deskSchema, newDesign, type DesignDesk } from './designBoard'

const database = 'guoling-studio-design-v1'
interface Record { revision: number; desk: DesignDesk }
type Change = { owner: { revision: number }; desk: DesignDesk }
const queues = new Map<string, Promise<Record>>()
const pending = new Map<string, Change>()

/** Serialize even across tab unmount/remount. The read + compare + write is one IndexedDB transaction. */
function transact(key: string, change?: Change): Promise<Record> {
  // Combine slider and text edits while a previous save is still outstanding.
  // Opening a different tab or loading the desk is always a barrier.
  const queued = pending.get(key)
  if (change && change.owner === queued?.owner) {
    queued.desk = change.desk
    return queues.get(key)!
  }
  if (change) pending.set(key, change)
  else pending.delete(key)
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => new Promise<Record>((resolve, reject) => {
    if (change && pending.get(key) === change) pending.delete(key)
    if (!key) throw new Error('请先打开工作区。')
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('desks')
    open.onerror = () => reject(new Error('本机设计存储不可用。'))
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('desks', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('desks'), read = store.get(key)
      let result: Record
      tx.oncomplete = () => { db.close(); if (change) change.owner.revision = result.revision; resolve(result) }
      tx.onabort = () => { db.close(); reject(new Error('本机存储未完成，请检查可用空间。')) }
      read.onsuccess = () => {
        const prior = read.result as Record | undefined
        try {
          if (prior !== undefined && (!prior || !Number.isSafeInteger(prior.revision) || prior.revision < 1)) throw new Error('设计记录损坏，已保留原数据。')
          if (change) {
            if ((prior?.revision ?? 0) !== change.owner.revision) throw new Error('此画布已在其他窗口更新，未覆盖。请先导出当前设计。')
            result = { revision: change.owner.revision + 1, desk: deskSchema.parse(change.desk) }
            store.put(result, key)
          } else if (prior) result = { revision: prior.revision, desk: deskSchema.parse(prior.desk) }
          else {
            const board = newDesign(true)
            result = { revision: 0, desk: { active: board.id, boards: [board] } }
          }
        } catch (e) {
          reject(e instanceof Error && !(e instanceof TypeError) && e.name !== 'ZodError' ? e : new Error('设计数据无法读取，原记录已保留。'))
          tx.abort()
        }
      }
    }
  }))
  queues.set(key, run)
  const release = () => { if (queues.get(key) === run) queues.delete(key) }
  void run.then(release, release)
  return run
}

export const loadDesign = (workspaceId: string) => transact(workspaceId)
export const saveDesign = (workspaceId: string, owner: { revision: number }, desk: DesignDesk) => transact(workspaceId, { owner, desk })
