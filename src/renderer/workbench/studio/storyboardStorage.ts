import { emptyStory, validateStory, type Story, type StoryProject } from './storyboard'

export type StoryDraft = StoryProject & { revision: string | null }
type Manifest = { revision: string; story: Story }
let connection: Promise<IDBDatabase> | undefined
function storyDb() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('guoling.studio.storyboard', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects')
      request.result.createObjectStore('media')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); connection = undefined }
      db.onclose = () => { connection = undefined }
      resolve(db)
    }
    request.onerror = () => { connection = undefined; reject(request.error) }
  })
}
export async function readStoryDraft(workspace: string) {
  if (!workspace) throw new Error('请先打开工作区。')
  const db = await storyDb()
  return new Promise<StoryDraft>((resolve, reject) => {
    const tx = db.transaction(['projects', 'media'])
    const request = tx.objectStore('projects').get(workspace)
    const sources = new Map<string, Blob>()
    request.onsuccess = () => {
      const data: Manifest | undefined = request.result
      if (!data) return
      try {
        if (!data.revision) throw new Error()
        for (const id of new Set(data.story.shots.map(s => s.asset))) {
          const file = tx.objectStore('media').get([workspace, id])
          file.onsuccess = () => sources.set(id, file.result)
        }
      } catch { tx.abort() }
    }
    tx.oncomplete = () => {
      try {
        const data: Manifest | undefined = request.result
        resolve(data ? { revision: data.revision, ...validateStory(data.story, sources) } : { revision: null, ...emptyStory() })
      } catch (error) { reject(error) }
    }
    tx.onabort = () => reject(new Error('无法读取本机分镜，原记录已保留。'))
  })
}

/** One transaction per edit. Typing captions never rewrites large video blobs.
 * IDB serializes overlapping readwrite transactions so stale tabs cannot replace newer work. */
export async function saveStoryDraft(workspace: string, before: StoryDraft, next: StoryDraft) {
  if (!workspace || !next.revision) throw new Error('分镜保存信息无效。')
  const db = await storyDb()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['projects', 'media'], 'readwrite')
    const projects = tx.objectStore('projects'), media = tx.objectStore('media')
    const request = projects.get(workspace)
    let conflict = false
    request.onsuccess = () => {
      if ((request.result?.revision ?? null) !== before.revision) { conflict = true; tx.abort(); return }
      for (const [id, blob] of next.media) if (before.media.get(id) !== blob) media.put(blob, [workspace, id])
      for (const id of before.media.keys()) if (!next.media.has(id)) media.delete([workspace, id])
      projects.put({ story: next.story, revision: next.revision }, workspace)
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(new Error(conflict ? '另一窗口已更新此工程。请先导出当前分镜，再重新打开。' : '本机保存失败，请检查剩余空间并导出当前分镜。'))
  })
}
