import { useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectData } from '../../core/v2/guolingProject'
import { glxImageUsage } from '../../core/v2/glxImage'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { textTarget } from '../../core/v2/guolingLinkageTargets'
import { pathKey } from '../../core/v2/projectPaths'
import { bytesToBase64 } from '../../shared/base64'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import { scanHtmlSource } from '../../shared/html/htmlSourceScanner'
import { htmlOwner, localReference } from '../../shared/html/v2/glxLocalReference'
import { SvgSourceEditor, type SvgAction } from '../ui/SvgSourceEditor'
import type { GlxBindingSeed } from './GlxBindingsDialog'
import { elementAt, type EditorHit } from './glxSourceEditing'
import type { HtmlSourceStructure } from '../../shared/html/htmlSourceStructure'

/** Limit the edit to the enclosing inline SVG, never the rendered page. */
export function inlineGraphic(tree: HtmlSourceStructure, hit: EditorHit) {
  const index = hit.path.findIndex(step => step.name === 'svg')
  if (index < 0) return
  const root = elementAt(tree, hit.path.slice(0, index + 1))
  if (!root?.address || !root.contentSpan) return
  return { ...root.address, initialPath: hit.path.slice(index + 1).map(step => step.index) }
}

export function projectImagePreview(project: ProjectData, owner: string) {
  const paths = new Map(Object.keys(project.files).map(path => [pathKey(path), path]))
  const urls = new Map<string, string>()
  return (href: string) => {
    const relative = localReference(owner, href)
    const asset = relative && paths.get(pathKey(relative))
    if (!asset) return
    let url = urls.get(asset)
    if (!url) {
      const file = project.files[asset], mime = fileResourceMime(asset)
      if (file === undefined || !mime.startsWith('image/')) return
      const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file
      url = 'data:' + mime + ';base64,' + bytesToBase64(bytes)
      urls.set(asset, url)
    }
    return url
  }
}

export function GlxInlineSvgEditor({ html, graphic, onClose, commit, onDirty, project, path, onBindings }: {
  html: string; graphic: NonNullable<ReturnType<typeof inlineGraphic>>; onClose(): void
  project?: ProjectData; path: string; onBindings?(seed: GlxBindingSeed): void
  commit(next: string): Promise<boolean>; onDirty?(value: boolean): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const [{ source, before, readings, resolvePreviewImage }] = useState(() => {
    // Parse as inert HTML first. Inline SVG commonly omits xmlns and allows
    // unquoted attributes that are invalid in a standalone XML document.
    const template = document.createElement('template')
    template.innerHTML = html.slice(graphic.from, graphic.to)
    const readings = new Map<string, string>()
    for (const { from, to } of project?.bindings.links ?? []) {
      if (to.path === path && template.content.getElementById(to.field))
        readings.set(to.field, [from.sheet ?? from.path, from.field].join('!'))
    }
    const root = template.content.firstElementChild!
    // An HTML image can use or switch to xlink:href. The XML draft needs its namespace.
    if (!root.hasAttribute('xmlns:xlink') && root.querySelector('image'))
      root.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:xlink', 'http://www.w3.org/1999/xlink')
    const resolvePreviewImage = project && projectImagePreview(project, htmlOwner(path, scanHtmlSource(html).tokens))
    return { source: new XMLSerializer().serializeToString(root), before: html, readings, resolvePreviewImage }
  })
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function close() {
    if (!pending.current || window.confirm('放弃本次尚未应用的图形修改？')) onClose()
  }
  function merge(svg: string) {
    if (svg === source) return html
    return html.slice(0, graphic.from) + svg + html.slice(graphic.to)
  }
  return createPortal(<dialog ref={dialog} className="glx-svg-dialog" aria-label="编辑内联图形" data-component-professional-editor=""
    onCancel={event => { event.preventDefault(); close() }}
    onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <SvgSourceEditor source={source} initialPath={graphic.initialPath} actionLabel="应用到网页" onClose={close}
      resolvePreviewImage={resolvePreviewImage}
      bindings={onBindings && project && Object.keys(project.files).some(p => /\.xlsx$/i.test(p)) ? readings : undefined}
      scope={<span>仅更新当前 SVG，拖动互动组时一并移动热区</span>}
      onDirty={dirty => { pending.current = dirty; onDirty?.(dirty) }}
      onApply={async (next, action) => {
        if (before !== html) throw new Error('网页原件已改变，请重新选取图形。')
        const after = merge(next)
        for (const [id, name] of readings) {
          if (textTarget(path, id, after).current !== textTarget(path, id, html).current)
            throw new Error('图层「' + id + '」关联 ' + name + '，请先修改原格或解绑。')
        }
        if (action?.type === 'bind') textTarget(path, action.id, after)
        const saved = action?.type === 'bind' && action.beforeId ? merge(action.beforeId) : after
        if (saved !== html && !await commit(saved)) throw new Error('未能应用图形修改，请核对当前稿。')
        onClose()
        if (action?.type === 'bind') onBindings?.({ targetPath: path, targetField: action.id,
          ...(saved !== after && { staged: { before: saved, after } }) })
      }} />
  </dialog>, document.body)
}

type Block = ProjectData['canvas']['blocks'][number]
type Change = { path: string; before?: string; after: string }
export interface SvgEditing {
  onWrite?(changes: Change[], revision: number, operations?: ProjectEditInput['operations']): Promise<void>
  onBindings?(seed: GlxBindingSeed): void
  onBehavior?(): void
  onSave?(): Promise<unknown>
  svgRef?: Ref<{ flush(): Promise<boolean> }>
  onSvgDirty?(dirty: boolean): void
}

function localName(project: ProjectData, path: string) {
  const names = new Set(Object.keys(project.files).map(name => name.toLowerCase()))
  const base = path.slice(0, -4)
  let i = 1
  while (names.has(base.toLowerCase() + '-副本' + i + '.svg')) i++
  return base + '-副本' + i + '.svg'
}

/** Fork in the same directory so relative resources still work. The new SVG,
 * placement and copied live readings are published in a single history entry. */
export function svgEdit(project: ProjectData, block: Block, after: string, separate: boolean) {
  const before = project.files[block.path]
  if (typeof before !== 'string' || block.locked) throw new Error('无法写入当前图形，请检查原件和图层锁。')
  if (!separate && project.canvas.blocks.some(b => b.path === block.path && b.locked))
    throw new Error('共享原件中有锁定的图层，请单独修改此处。')
  const path = separate ? localName(project, block.path) : block.path
  const operations: ProjectEditInput['operations'] = []
  if (separate) operations.push({ op: 'block.update', blockId: block.id, patch: { path } })
  for (const link of project.bindings.links) {
    if (link.to.path !== block.path) continue
    const { field } = link.to
    if (textTarget(path, field, after).current !== textTarget(block.path, field, before).current)
      throw new Error('图层「' + field + '」正与原格联动。请先改原格，或在数据联动中保留当前值并解绑。')
    if (separate) operations.push({ op: 'binding.link', binding: {
      ...link, id: crypto.randomUUID(), to: { ...link.to, path },
    } })
  }
  const changes: Change[] = [{ path, after, ...(!separate && { before }) }]
  return { changes, operations, path }
}

type Props = SvgEditing & {
  project: ProjectData; block: Block; source: string; revision: number
  onClose(): void; onImage(): void
}
export function GlxSvgEditor(props: Props) {
  const { onWrite, onBindings, onBehavior, onClose, onImage, svgRef, onSvgDirty } = props
  const [base] = useState(() => ({ project: props.project, block: props.block, source: props.source, revision: props.revision }))
  const { project, block, source, revision } = base
  const [{ count, indirect, locked }] = useState(() => glxImageUsage(project, block.path))
  const [separate, setSeparate] = useState(count > 1)
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const readings = new Map(project.bindings.links.filter(link => link.to.path === block.path)
    .map(({ from, to }) => [to.field, [from.sheet ?? from.path, from.field].join('!')]))
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function leave(next: () => void) {
    if (pending.current && !window.confirm('放弃本次尚未应用的图形修改？')) return
    next()
  }
  async function apply(next: string, action?: SvgAction) {
    if (!onWrite) return
    let path = block.path
    if (action?.type === 'bind') {
      if (!Object.keys(project.files).some(p => /\.xlsx$/i.test(p))) throw new Error('请先在工程中加入工作簿，再联动此图层。')
      textTarget(path, action.id, next)
    }
    // A missing id is staged for the binding dialog. Cancelling the link
    // must not leave an unused generated identifier in an imported original.
    const saved = action?.type === 'bind' ? action.beforeId ?? next : next
    const change = saved !== source || separate && action?.type === 'bind' ? svgEdit(project, block, saved, separate) : undefined
    const operations = change?.operations ?? []
    if (action?.type === 'page') operations.push({ op: 'outlet.set', blockId: block.id, pageId: block.pageId,
      id: action.id, target: action.pageId ? { pageId: action.pageId } : null })
    if (change || operations.length) await onWrite(change?.changes ?? [], revision, operations)
    path = change?.path ?? path
    pending.current = false
    onSvgDirty?.(false)
    onClose()
    if (action?.type === 'behavior') onBehavior?.()
    if (action?.type === 'bind') onBindings?.({ targetPath: path, targetField: action.id,
      ...(saved !== next && { staged: { before: saved, after: next } }), pageId: block.pageId, blockId: block.id })
  }
  return createPortal(<dialog ref={dialog} className="glx-svg-dialog" aria-label="编辑图形" data-component-professional-editor=""
    onCancel={e => { e.preventDefault(); leave(onClose) }}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <SvgSourceEditor source={source} filename={block.path.split('/').at(-1)}
      onApply={apply} onClose={() => leave(onClose)} onImage={() => leave(onImage)}
      onDirty={value => { pending.current = value; onSvgDirty?.(value) }} flushRef={svgRef} onSave={props.onSave}
      bindings={onBindings ? readings : undefined} behavior={!!onBehavior} separate={separate}
      destinations={onWrite && { pages: project.deck.pages, outlets: block.outlets }}
      actionLabel={separate ? '应用到此处' : '更新原件'}
      scope={<label className="svg-scope" title={block.path}>
        <select aria-label="图形修改范围" value={separate ? 'local' : 'source'} onChange={e => setSeparate(e.target.value === 'local')}>
          <option value="local">{block.global ? '此全局放置' : '仅此处'} · 独立副本</option>
          <option value="source" disabled={locked}>修改原件 · {count} 处{locked ? '（有图层锁定）' : ''}</option>
        </select>
        {indirect > 0 && <small>其他内容也可能引用原件</small>}
      </label>} />
  </dialog>, document.body)
}
