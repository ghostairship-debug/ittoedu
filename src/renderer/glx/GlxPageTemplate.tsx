import { useDeferredValue, useMemo, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { id, type ProjectData } from '../../core/v2/guolingProject'
import { GlxPageThumbnail } from './GlxPageThumbnail'
import type { Page, RailEdit } from './glxPageOperations'
import { layouts, slotKey, templateDraft, templateParts, type Layout, type TemplateFields } from './glxTemplateDraft'
import './GlxPageTemplate.css'

type Props = {
  copyIssue?: string
  page: Page; project: ProjectData; readOnly?: boolean; onEdit: RailEdit
  run(commit: () => Promise<void>, next?: string): void; onBack(): void
}

export function GlxPageTemplate({ page, project, readOnly, onEdit, run, onBack, copyIssue }: Props) {
  const [layout, setLayout] = useState<Layout>(copyIssue ? '封面' : '参考本页')
  const [values, setValues] = useState<Partial<Record<Layout, TemplateFields>>>({})
  const [query, setQuery] = useState('')
  const [visible, show] = useState(40)
  const [linear, enableLinear] = useState(project.deck.pages.length === 1)
  // Keep the source addresses the user actually saw. If another edit changes
  // the reference, the copy transaction compares its original before writing.
  const [reference] = useState(() => templateParts(project, page, '参考本页'))
  const parts = useMemo(() => layout === '参考本页' ? reference : templateParts(project, page, layout),
    [layout, reference, page, project])
  const fields = values[layout]
  const title = fields?.title ?? (layout === '参考本页' ? page.title + ' 副本' : layout)
  const update = (key: string, value: string) => setValues(data => ({ ...data, [layout]: { ...data[layout], [key]: value } }))
  const draft = useMemo(() => templateDraft(project, page, layout, parts, fields ?? {}, title.trim()),
    [project, page, layout, parts, fields, title])
  const preview = useDeferredValue(draft)
  const apply = () => run(() => {
    const { operations, changes, pageId } = draft
    return onEdit(project.deck.navigation === 'authored' && linear
      ? [...operations, { op: 'page.update', pageId, patch: {}, navigation: 'linear' }]
      : operations, changes)
  }, draft.pageId)
  const valid = id.safeParse(title).success
  const search = query.trim().toLocaleLowerCase()
  const slots = parts.flatMap(part => part.slots.map((slot, i) => ({ part, slot, key: slotKey(part, slot), index: i + 1 })))
  const found = !search ? slots : slots.filter(({ slot, part }) => (slot.value + ' ' + part.label).toLocaleLowerCase().includes(search))
  return <div className="glx-rail-pop glx-template" role="dialog" aria-label="套用模板">
    <div>
      <button onClick={onBack} aria-label="返回页面选项"><ArrowLeft size={14} /></button>
      <label>版式<select aria-label="版式" value={layout}
        onChange={e => { setLayout(e.target.value as Layout); setQuery(''); show(40) }}>
        {layouts.map(item => <option key={item} disabled={item === '参考本页' && !!copyIssue}
          title={item === '参考本页' ? copyIssue : undefined}>{item}</option>)}
      </select></label>
      <button className="glx-template-add" disabled={!valid || readOnly || layout === '参考本页' && !!copyIssue} onClick={apply}>生成新页</button>
    </div>
    <label>新页名称<input value={title} onChange={e => update('title', e.target.value)} /></label>
    {!valid && <p role="alert">请为新页填写纯文字名称。</p>}
    {project.deck.navigation === 'authored' && <label>
      <input type="checkbox" checked={linear} onChange={e => enableLinear(e.target.checked)} />
      显示读者翻页（全工程）{!linear && ' · 关闭时请自行衔接新页'}
    </label>}
    <figure aria-label="静态预览">
      <GlxPageThumbnail project={preview.preview} page={preview.displayPage} />
      <figcaption>{layout === '参考本页'
        ? '原页保持不变。改写仅用于新页，沿用原有媒体和全局层。'
        : '新页沿用本页尺寸。'}预览不运行脚本。</figcaption>
    </figure>
    {slots.length > 6 && <input aria-label="搜索原文" placeholder="搜索原文或图层" type="search"
      value={query} onChange={e => { setQuery(e.target.value); show(40) }} />}
    {!found.length && <p>{search ? '没有找到匹配的原文。' : '未找到可填入的静态文字。可生成副本后在画面中继续修改。'}</p>}
    {!!found.length && <section>
      {found.slice(0, visible).map(({ part, slot, key, index }) => <div key={key}>
        <label>
          <span>{parts.length > 1 && part.label + ' · '}{slot.label} {index}</span>
          <textarea rows={slot.value.length > 30 ? 3 : 1} value={fields?.[key] ?? slot.value}
            onChange={e => update(key, e.target.value)} />
        </label>
        {fields?.[key] !== undefined && fields[key] !== slot.value &&
          <button type="button" title={'恢复为 ' + slot.value} onClick={() => update(key, slot.value)}>还原</button>}
      </div>)}
      {found.length > visible && <button onClick={() => show(visible + 40)}>显示更多（还剩 {found.length - visible} 条）</button>}
    </section>}
  </div>
}
