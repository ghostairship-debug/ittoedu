import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FilePlus2, FolderOpen, GitFork, X } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { isSourcePath, sourceIndex } from '../../core/v2/projectPaths'
import { searchIndex } from './glxSearchIndex'

type Props = {
  project: ProjectData; active: string; disabled: boolean
  label(path: string): string
  entry?: string; onEntry(pageId: string): void
  tabs: { path: string; created?: boolean }[]
  dirty: Set<string>
  drafts(): Record<string, string>
  open(path: string, range?: { from: number; to: number }, created?: boolean): boolean
  close(path: string): void
  onExternal?(path: string): void
}

export function GlxSourceTabs({ project, active, label, disabled, entry, onEntry, tabs, dirty, drafts, open, close, onExternal }: Props) {
  const [adding, add] = useState(false)
  const [filename, rename] = useState(active.slice(0, active.lastIndexOf('/') + 1))
  const [error, warn] = useState('')
  const [review, inspect] = useState<{ index: ReturnType<typeof searchIndex>; sources: ProjectData['files'] }>()
  const strip = useRef<HTMLDivElement>(null)
  const paths = useMemo(() => Object.keys(project.files).filter(path => typeof project.files[path] === 'string').sort(), [project.files])
  const dependencies = [...new Set(review?.index.dependencies.get(active)?.map(d => d.path))]
  const places = review?.index.placements.get(active) ?? []
  const imports = review ? [...review.index.dependencies].flatMap(([path, refs]) =>
    refs.filter(d => d.path === active).map(({ from, to }) => ({ path, from, to }))) : []
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [active])
  function create() {
    const name = filename.trim().replaceAll('\\', '/')
    if (!isSourcePath(name)) return warn('请填写工程内相对路径，例如 src/theme.css。')
    try {
      sourceIndex([...Object.keys(project.files), ...project.manifest.media ?? [],
        ...tabs.filter(t => t.created).map(t => t.path), name])
    } catch { return warn('此路径或同名目录已存在，请换一个名称。') }
    open(name, undefined, true)
  }
  function inspectSources() {
    if (review) return inspect(undefined)
    add(false)
    try {
      const sources = { ...project.files, ...drafts() }
      inspect({ sources, index: searchIndex({ ...project, files: sources }, false, [], 0) })
    } catch { warn('暂时无法分析引用，仍可直接编辑文件。') }
  }
  function links(files: string[]) {
    return files.map(path => <button type="button" key={path} disabled={!paths.includes(path) && !tabs.some(t => t.path === path)}
      onClick={() => open(path)}>{path}</button>)
  }
  return <div className="glx-source-nav">
    <div className="glx-source-strip">
      <label title="打开工程中的其他源文件"><FolderOpen />
        <select aria-label="工程文件" value="" disabled={disabled} onChange={e => open(e.currentTarget.value)}>
          <option value="" disabled>工程文件</option>
          {paths.map(path => <option key={path} value={path} title={path}>{path.startsWith('web/') ? label(path) : path}</option>)}
        </select>
      </label>
      <button aria-label="新建文件" title="新建文件" disabled={disabled} aria-expanded={adding}
        onClick={() => { add(!adding); inspect(undefined); warn('') }}><FilePlus2 /></button>
      <div ref={strip} role="tablist" aria-label="原件文件标签">
        {tabs.map(({ path }, i) => <div key={path}>
          <button role="tab" aria-selected={path === active} title={path} disabled={disabled}
            onClick={() => open(path)}>
            {dirty.has(path) && <i aria-label="待应用" />}{label(path)}
          </button>
          {i > 0 && !dirty.has(path) && <button aria-label={'关闭 ' + label(path)} title="关闭文件标签" disabled={disabled}
            onClick={() => close(path)}><X /></button>}
        </div>)}
      </div>
      <button aria-label="入口与依赖" aria-expanded={!!review} disabled={disabled} title="入口页、依赖与使用处"
        onClick={inspectSources}><GitFork /><span>入口与依赖</span></button>
      {onExternal && <button disabled={disabled || !paths.includes(active)}
        title="来源与外改 · 取出已应用的当前稿，编辑器草稿需先应用" onClick={() => onExternal(active)}>来源与外改</button>}
    </div>
    {adding && <form className="glx-source-add" onSubmit={e => { e.preventDefault(); create() }}>
      <input autoFocus aria-label="新文件相对路径" placeholder="src/theme.css" value={filename}
        onChange={e => { rename(e.currentTarget.value); warn('') }}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); add(false); warn('') } }} />
      <button type="submit" disabled={disabled}>新建</button>
      <button type="button" onClick={() => { add(false); warn('') }}>取消</button>
    </form>}
    <DismissibleError className="glx-source-issue" message={error} onDismiss={() => warn('')} />
    {review && <div className="glx-source-links">
      <label>工程入口页
        <select aria-label="工程入口页" value={entry} disabled={disabled} onChange={e => onEntry(e.currentTarget.value)}>
          {project.deck.pages.map(page => <option key={page.id} value={page.id}>{page.title} · {page.path}</option>)}
        </select>
      </label>
      <div>生效位置　{places.length ? places.map(item => item.title).join('、') : '未找到明确放置'}</div>
      <div>引用了　{dependencies.length ? links(dependencies) : '未发现本地依赖'}</div>
      {!!imports.length && <div>使用此文件　{imports.map(({ path, from, to }, index) => {
        const source = review.sources[path]
        const line = typeof source === 'string' && from !== undefined ? source.slice(0, from).split(/\r\n?|\n/).length : undefined
        return <button type="button" key={index} onClick={() => {
          const current = drafts()[path] ?? project.files[path]
          if (current !== source) return warn('引用位置已有变化，请重新展开入口与依赖。')
          open(path, from !== undefined && to !== undefined ? { from, to } : undefined)
        }}>{path}{line && ' · 第 ' + line + ' 行'}</button>
      })}</div>}
      <small>按展开时的当前输入查找。点文件改内容，增删引用请编辑引入它的源码。</small>
    </div>}
  </div>
}
