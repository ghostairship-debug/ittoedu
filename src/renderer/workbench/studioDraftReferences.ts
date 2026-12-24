import type { WorkbenchSurface } from '../lessonWorkspace/view/WorkbenchSurface'

/** Both the + menu and @ read the active editor only when a reference is picked. */
export function studioReferenceChoices(surface: WorkbenchSurface) {
  const options = []
  if (surface.studioReference.current)
    options.push({ id: 'studio-selection', label: '当前选区', detail: '将对象快照插入草稿', source: surface.studioReference })
  if (surface.canvasReference?.current)
    options.push({ id: 'studio-canvas', label: '当前画布', detail: '引用画布尺寸和图层数据，图片仅列名称', source: surface.canvasReference })
  return options
}

export { timelineSnapshot } from '../../shared/workbench/storyboardChat'

/** Studio editors append these blocks to the existing plain-text draft. Fold
 * only intact trailing blocks, so persistence and sending keep the same text. */
export function studioDraftReferences(draft: string) {
  const snapshots: { name: string; kind: string; text: string }[] = []
  let body = draft
  while (body.endsWith('}')) {
    const split = body.lastIndexOf('\n\n')
    const text = body.slice(split < 0 ? 0 : split + 2)
    const [header, ...rows] = text.split('\n')
    const title = /^【(.+) · (选区快照|画布快照|分镜快照)】$/.exec(header)
    if (!title || !rows.length) break
    const kind = title[2]
    if (kind === '分镜快照' ? rows.length !== 1 || !rows[0].startsWith('{')
      : kind === '画布快照' ? rows.length !== 2 || !rows[1].startsWith('{') : !rows.every(row => /^.+ \{.*\}$/.test(row))) break
    const unit = title[1] === '工作流节点' ? '个节点' : title[1] === '设计图层' ? '个图层' : title[1].includes('镜头') ? '个镜头' : '项'
    const name = kind !== '选区快照' ? title[1] : rows.length > 1 ? rows.length + ' ' + unit : rows[0].split(' {')[0] || title[1]
    snapshots.unshift({ name, kind, text })
    body = split < 0 ? '' : body.slice(0, split)
  }
  return {
    body, snapshots,
    compose(text: string, remove?: number) {
      return [text, ...snapshots.filter((_, index) => index !== remove).map(item => item.text)].filter(Boolean).join('\n\n')
    },
  }
}
