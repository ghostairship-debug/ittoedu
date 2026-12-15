// Local editor state only. A workbook address and the last imported cells must
// never travel with the published HTML or with a copy of the presentation.
let connection: Promise<IDBDatabase> | undefined

function openLinks() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('guoling.xlsxSources', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onerror = () => { connection = undefined; reject(request.error) }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); connection = undefined }
      db.onclose = () => { connection = undefined }
      resolve(db)
    }
  })
}

export async function readXlsxLinks<T>(key: string[]): Promise<Map<string, T>> {
  const db = await openLinks()
  return new Promise((resolve, reject) => {
    const request = db.transaction('files').objectStore('files').get(key)
    request.onsuccess = () => resolve(request.result instanceof Map ? request.result : new Map())
    request.onerror = () => reject(request.error)
  })
}

export async function writeXlsxLinks<T>(key: string[], links: Map<string, T>) {
  const db = await openLinks()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(new Error('本机未能保存 Excel 关联，请检查可用空间。'))
    if (links.size) tx.objectStore('files').put(links, key)
    else tx.objectStore('files').delete(key)
  })
}
