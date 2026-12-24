import type { ProjectData } from '../../core/v2/guolingProject'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { applyHtmlSourceEdit } from '../../shared/html/htmlSourceEdits'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { inspectHtmlSource } from '../../shared/html/htmlSourceStructure'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { elementAt, type EditorHit } from './glxSourceEditing'

/** A direct src on a media element takes precedence over its fallback sources.
 * Keep the element, its controls, captions, listeners and sibling players. */
export function programMedia(project: ProjectData, owner: string, source: string, hit: EditorHit) {
  const tag = hit.path.at(-1)?.name
  if (tag !== 'audio' && tag !== 'video') return
  const media = elementAt(inspectHtmlSource(source), hit.path)
  const target = media?.address
  if (!target || media?.name !== tag) return
  const path = htmlOwner(owner, scanHtmlSource(source).tokens)
  const current = localReference(path, media.attributes.src ?? '')
  const files = [...new Set([...project.manifest.media ?? [], ...Object.keys(project.files)])]
    .filter(file => file !== current && fileResourceMime(file).startsWith(tag + '/'))
  return { files, replace(file: string) {
    if (!files.includes(file)) throw new Error('请重新选择工程中的音视频。')
    const folder = path.split('/').slice(0,-1), parts = file.split('/')
    let i = 0
    while (i < folder.length && folder[i] === parts[i]) i++
    const src = '../'.repeat(folder.length - i) + parts.slice(i).map(encodeURIComponent).join('/')
    const result = applyHtmlSourceEdit(source, { type:'attributes', target, patch:{ src } })
    if (!result.ok) throw new Error(result.message)
    return result.source
  } }
}
