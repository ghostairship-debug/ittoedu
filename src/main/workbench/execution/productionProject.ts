import path from 'node:path'
import { z } from 'zod'
import { documentRelativePathSchema } from '../../../shared/document/resources'
import { normalizeWorkspacePath } from '../../../shared/workspaceIdentity'

const differences = z.array(z.strictObject({ old: z.string().min(1), text: z.string() })).min(1)
export function productionChanges(text: string) {
  const body = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i, '$1')
  return differences.parse(JSON.parse(body))
}

export const editFormat = 'JSON 数组，每项 {"old":"唯一匹配的连续原文","text":"替换内容"}。精确保留引文空格，修改互不重叠。插入只引必要的短原文，包裹未改内容可分两端插入，避免重抄中间原文。'

export function projectAuthorGuide(editing: boolean, entry: string, offline?: string) {
  return '交可编辑工程原件，入口为 ' + JSON.stringify(entry) + '。'
    + (offline ? '软件会从入口自动装配独立页 ' + JSON.stringify(offline) + '，不要另写该页或打包脚本。' : '')
    + '只按文件交稿。每个新文件以独立一行 <<<file 相对路径>>> 开头，下一行起写完整原文，不加围栏。'
    + (editing ? '已有文件仅交局改，每件用独立一行 <<<patch 相对路径>>> 开头，下一行给 ' + editFormat + '以当前稿为准，保留手改，未改的文件不交。' : '')
    + '同一文件只交一次。尽量一次交齐。确需分批时只在完整文件后换行写 <<<more>>> 结束本批，最后一批省略。'
}

// Only a standalone trailer continues the author. Neither missing references
// nor anything inside a manuscript is an instruction to run another turn.
export function splitProjectBatch(body: string) {
  const trailer = /(?:^|\r?\n)<<<more>>>[ \t]*(?:\r?\n[ \t]*)*$/.exec(body)
  return trailer ? { body: body.slice(0, trailer.index), more: true } : { body, more: false }
}

export type ProjectPart = { to: string; body: string | z.infer<typeof differences> }

// Split and validate the complete batch before handing any part to the existing
// file service. It still checks the resolved target, grant and current version.
export function projectParts(body: string, root: string, editing: boolean, offline?: string, priorTargets = new Set<string>()): ProjectPart[] {
  const headers = [...body.matchAll(/^<<<(file|patch)[ \t]+([^<>\r\n]+?)>>>[ \t]*\r?$/gm)]
  if (!headers.length || body.slice(0, headers[0]!.index).trim()) throw new Error('需要按文件交原文或局改。')
  const batchTargets = new Set<string>()
  const destination = offline && normalizeWorkspacePath(path.resolve(root, offline))
  const parts = headers.map((header, i) => {
    const to = header[2]!.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '')
    if (!root || !documentRelativePathSchema.safeParse(to).success)
      throw new Error('请给工作区内的相对文件路径。')
    const key = normalizeWorkspacePath(path.resolve(root, to))
    if (key === destination) throw new Error('独立页由软件生成，请仅交工程原件。')
    if (batchTargets.has(key)) throw new Error('本批重复交件，请合并同一文件的修改：' + to)
    if (priorTargets.has(key)) throw new Error('同一件原稿重复交付：' + to)
    batchTargets.add(key)
    const next = headers[i + 1]
    // The single line break introducing the next marker belongs to the
    // framing. All indentation, in-file line breaks and blank lines survive.
    const raw = body.slice(header.index + header[0].length + 1, next?.index)
    const text = next ? raw.replace(/\r?\n$/, '') : raw
    if (!text.length) throw new Error('未收到文件内容：' + to)
    if (header[1] === 'file') return { to, body: text }
    if (!editing) throw new Error('新建工程不能修改已有文件：' + to)
    return { to, body: productionChanges(text) }
  })
  for (const key of batchTargets) priorTargets.add(key)
  return parts
}
