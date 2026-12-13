import { z } from 'zod'

export const libraryKinds = { source: '项目资料', glossary: '术语表', brand: '品牌规范', template: '操作模板' }
const entry = z.object({
  id: z.string().min(1),
  kind: z.enum(['source', 'glossary', 'brand', 'template']),
  title: z.string().trim().min(1),
  text: z.string().refine(value => !!value.trim()),
  source: z.string().optional(),
}).strict()
const collection = z.object({ workspaceId: z.string().min(1), items: z.array(entry) }).strict()
export type StudioEntry = z.infer<typeof entry>
export const libraryKey = (id: string) => 'guoling:studio:library:v1:' + id
export const blankEntry = (): StudioEntry => ({ id: crypto.randomUUID(), kind: 'source', title: '', text: '' })

export function readLibrary(workspaceId: string): StudioEntry[] {
  if (!workspaceId) throw new Error('请先打开工作区。')
  const raw = localStorage.getItem(libraryKey(workspaceId))
  if (raw === null) return []
  try {
    const data = collection.parse(JSON.parse(raw))
    if (data.workspaceId !== workspaceId || new Set(data.items.map(item => item.id)).size !== data.items.length) throw new Error()
    return data.items
  } catch { throw new Error('此工作区的资料记录无法读取，原记录已保留。') }
}

/** Re-read before every mutation. Never replace an unreadable or concurrently edited entry. */
export async function updateLibrary(workspaceId: string, before: StudioEntry | undefined, next: StudioEntry | null) {
  const key = libraryKey(workspaceId)
  const write = () => {
    const items = readLibrary(workspaceId)
    const position = items.findIndex(item => item.id === (before ?? next)?.id)
    if (JSON.stringify(items[position]) !== JSON.stringify(before)) throw new Error('这条资料已在别处更新。请复制当前输入后重新打开资料。')
    if (next) {
      const valid = entry.parse(next)
      if (position < 0) items.unshift(valid)
      else items[position] = valid
    } else if (position >= 0) items.splice(position, 1)
    try { localStorage.setItem(key, JSON.stringify({ workspaceId, items })) }
    catch { throw new Error('本机存储空间不足或不可用。请缩短内容或清理不再需要的条目。') }
    return items
  }
  return navigator.locks?.request ? navigator.locks.request(key, write) : write()
}

export function decodeMaterial(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  let text: string
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes) }
  catch { throw new Error('请先将文件另存为 UTF-8 或带 BOM 的 UTF-16 文本。') }
  if (/[\u0000-\u0008\u000B\u000E-\u001F]/.test(text)) throw new Error('检测到非文本内容，请选择文本文件。')
  if (!text.trim()) throw new Error('文件没有可用的文本。')
  return text.replace(/\r\n?/g, '\n')
}

// Only user-created operation templates interpret {{fields}}. Imported source
// material always remains plain text, including HTML and template delimiters.
const placeholder = /\{\{([^{}\r\n]+)\}\}/g
export function templateFields(entries: readonly StudioEntry[], only?: ReadonlySet<string>) {
  const fields = new Set<string>()
  for (const item of entries) {
    if (item.kind !== 'template') continue
    for (const match of item.text.matchAll(placeholder)) {
      const field = match[1].trim()
      if (!field || (only && !only.has(field))) continue
      fields.add(field)
      // A file marked as a template can contain thousands of distinct fields.
      if (fields.size > 256) throw new Error('组合中有超过 256 个参数，请减少模板数量或将原文保存为项目资料。')
      if (fields.size === only?.size) return [...fields]
    }
  }
  return [...fields]
}
export function composeLibrary(entries: readonly StudioEntry[], values: ReadonlyMap<string, string>) {
  let expansion = 0
  return entries.map(item => {
    const text = item.kind === 'template'
      ? item.text.replace(placeholder, (raw, key: string) => {
        const value = values.get(key.trim()) || raw
        expansion += Math.max(0, value.length - raw.length)
        if (expansion > 5 * 1024 * 1024) throw new Error('参数展开后内容过长，请缩短参数或减少重复占位符。')
        return value
      })
      : item.text
    const heading = '【' + libraryKinds[item.kind] + ' · ' + item.title + '】'
    return heading + '\n' + text
  }).join('\n\n')
}
