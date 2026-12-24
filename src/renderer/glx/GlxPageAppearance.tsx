import { DismissibleError } from '../ui/DismissibleError'
import { useState } from 'react'
import { ImagePlus } from 'lucide-react'
import { backgroundLayers, pageChapters, type BackgroundScope, type ProjectData } from '../../core/v2/guolingProject'
import { assignedBackground, backgroundKey, editBackground } from '../../core/v2/glxBackground'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { isGlxImage } from '../../shared/workbench/glxImageDisplay'
import { NumberInput } from './GlxInspectorFields'
import { readNumber, type InspectorForms } from './useGlxInspectorDrafts'

type Page = ProjectData['deck']['pages'][number]
type Operations = ProjectEditInput['operations']

function common(pages: Page[], field: 'width' | 'height') {
  return pages.every(page => page[field] === pages[0][field]) ? pages[0]?.[field] : undefined
}

function colorValue(color = '#ffffff') {
  return color.length <= 5 ? '#' + color.slice(1, 4).split('').map(n => n + n).join('') : color.slice(0, 7)
}

export function GlxPageAppearance({ page, selectedPages, project, forms, readOnly, onImportBackground, state }: {
  page: Page
  state?: ProjectData['canvas']['states'][number]
  selectedPages: string[]
  project: ProjectData
  forms: InspectorForms
  readOnly?: boolean
  onImportBackground?(scope: BackgroundScope): Promise<void>
}) {
  const key = 'size:' + page.id
  const draft = forms.drafts.get(key)
  const [scope, setScope] = useState(String(draft?.data.get('scope') ?? 'current'))
  const [layerKey, setLayerKey] = useState('page')
  const [reset, clear] = useState(0)
  const [importing, setImporting] = useState(false)
  const [importError, setImportError] = useState('')
  const { deck, files, manifest } = project
  const targets = deck.pages.filter(p => draft?.pages ? draft.pages.includes(p.id)
    : scope === 'current' ? p.id === page.id : scope === 'selection' ? selectedPages.includes(p.id) : true)
  const [fit, setFit] = useState(draft?.data.get('fit') === 'scale')
  const [includeGlobal, setIncludeGlobal] = useState(draft?.data.has('scaleGlobal') ?? scope === 'all')
  const hasGlobal = project.canvas.blocks.some(b => b.global && targets.some(p => p.id === b.pageId))
  const layers = backgroundLayers(project, page, state)
  const layer = layers.find(l => backgroundKey(l.scope) === layerKey ||
    layerKey.startsWith('state-') && typeof l.scope === 'object' && 'stateId' in l.scope) ?? layers.find(l => l.scope === 'page')!
  const base = layer.scope === 'deck'
  const bgKey = (base ? 'deck' : backgroundKey(layer.scope)) + '-bg:' + page.id
  const active = layer.background
  const parents = layers.slice(0, layers.indexOf(layer)).reverse()
  const inherited = (field: 'color' | 'image') => parents.find(l => l.background?.[field])
  const sources = [...new Set([...Object.keys(files), ...manifest.media ?? []])].filter(isGlxImage)
  const background = forms.drafts.get(bgKey)
  const changed = background?.data
  const basis = (field: 'color' | 'image') => base || active?.[field] ? layer.label : '继承 · ' + (inherited(field)?.label ?? '无')

  function backgroundChange(current: ProjectData, field: 'color' | 'image', value?: string): Operations {
    const latest = current.deck.pages.find(p => p.id === page.id)
    if (!latest) throw new Error('原页面已移除')
    if (typeof layer.scope === 'object' && 'depth' in layer.scope &&
      JSON.stringify(pageChapters(latest)) !== JSON.stringify(pageChapters(page))) throw new Error('章节已变化，请核对。')
    const prior = assignedBackground(current, latest, layer.scope)
    if (prior?.[field] !== active?.[field] && value !== prior?.[field]) throw new Error('背景已变化，请核对')
    const next = { ...prior }
    if (field === 'image' && changed?.has('color')) next.color = String(changed.get('color'))
    if (value) next[field] = value
    else delete next[field]
    return [editBackground(page.id, layer.scope, next)]
  }

  function size(data: FormData, current: ProjectData): Operations {
    return targets.flatMap(original => {
      const p = current.deck.pages.find(t => t.id === original.id)
      if (!p || p.width !== original.width || p.height !== original.height) throw new Error('原页面或画幅已变化，请核对')
      const dim = (field: 'width' | 'height') => data.get(field) === '' && common(targets, field) === undefined
        ? p[field] : readNumber(data, field)
      const width = dim('width'), height = dim('height')
      if (width <= 0 || height <= 0) throw new Error('画幅宽高必须大于零')
      if (width === p.width && height === p.height) return []
      return [{ op: 'page.update' as const, pageId: p.id, patch: { width, height }, scaleContent: data.get('fit') === 'scale',
        ...(data.has('scaleGlobal') && { scaleGlobal: true }) }]
    })
  }

  return <div inert={readOnly} className="glx-page-settings">
    <label className="glx-setting">画幅范围<select aria-label="画幅范围" disabled={!!draft} value={scope} onChange={e => {
      setScope(e.currentTarget.value)
      setIncludeGlobal(e.currentTarget.value === 'all')
    }}>
      <option value="current">当前页</option>
      <option value="selection" disabled={!selectedPages.length}>所选 {selectedPages.length} 页</option>
      <option value="all">全作 {deck.pages.length} 页</option>
    </select></label>
    <form key={JSON.stringify([targets.map(p => [p.id, p.width, p.height]), reset])}
      {...forms.bindForm(key, form => forms.put({ key, label: '画幅', pageId: page.id, pages: targets.map(p => p.id),
        data: new FormData(form), prepare: size }))}>
      <input type="hidden" name="scope" value={scope} />
      <div className="glx-inspector__actions">
        {(['width', 'height'] as const).map(field => <label key={field}>画幅{field === 'width' ? '宽' : '高'}
          <NumberInput name={field} min={1} placeholder="混合" defaultValue={String(draft?.data.get(field) ?? common(targets, field) ?? '')} />
        </label>)}
      </div>
      <select name="fit" aria-label="画幅变更方式" value={fit ? 'scale' : 'keep'} onChange={e => {
        setFit(e.currentTarget.value === 'scale')
        if (!draft) e.stopPropagation()
      }}>
        <option value="keep">保留原坐标</option><option value="scale">内容等比适配</option>
      </select>
      {hasGlobal && <label hidden={!fit}>
        <input name="scaleGlobal" type="checkbox" checked={includeGlobal} onChange={e => {
          setIncludeGlobal(e.currentTarget.checked)
          if (!draft) e.stopPropagation()
        }} />同时适配全局层
      </label>}
      <div className="glx-inspector__actions">
        {draft ? <button type="button" onClick={() => { forms.discard(key); clear(n => n + 1) }}>放弃输入</button>
          : <button type="button" title="恢复 1280 × 720" disabled={!targets.length} onClick={() => forms.commit(targets.map(p => ({
            op: 'page.update', pageId: p.id, patch: { width: 1280, height: 720 }, scaleContent: fit,
            ...(fit && includeGlobal && hasGlobal && { scaleGlobal: true }),
          })))}>恢复默认</button>}
        <button type="submit" disabled={!targets.length}>应用画幅</button>
      </div>
    </form>
    {fit && <p>按比例居中适配页面内容和镜头。{hasGlobal && (includeGlobal
      ? '全局对象按归属页的比例调整一次，所有引用页同步变化。' : '全局对象保持原位和尺寸。')}</p>}
    <label className="glx-setting">背景范围<select aria-label="背景范围" value={backgroundKey(layer.scope)} disabled={!!background || importing}
      onChange={e => { setImportError(''); setLayerKey(e.currentTarget.value) }}>
      {layers.map(l => <option key={backgroundKey(l.scope)} value={backgroundKey(l.scope)}>
        {l.scope === 'page' ? '当前页' : l.scope === 'deck' ? '全作默认' : l.label}
      </option>)}
    </select></label>
    <form className="glx-background-color" key={bgKey + reset + (active?.color ?? inherited('color')?.background?.color)}
      {...forms.bindForm(bgKey, form => forms.put({ key: bgKey, label: '背景色', pageId: page.id,
        data: new FormData(form), prepare: (fields, current) => backgroundChange(current, 'color', String(fields.get('color'))) }))}>
      <label>底色 · {basis('color')}<input aria-label="背景颜色" type="color" name="color"
        list="glx-project-colors" defaultValue={String(changed?.get('color') ?? colorValue(active?.color ?? inherited('color')?.background?.color))} /></label>
      <datalist id="glx-project-colors">{deck.palette?.color.filter(c => /^#[a-f0-9]{6}$/i.test(c)).map(c => <option key={c} value={c}/>)}</datalist>
      {background ? <>
        <button type="button" onClick={() => { forms.discard(bgKey); clear(n => n + 1) }}>取消</button>
        <button type="submit">应用底色</button>
      </> : <button type="button" disabled={!active?.color} onClick={() => forms.commit(backgroundChange(project, 'color'))}>
        {base ? '清除底色' : '继承底色'}</button>}
    </form>
    <label>背景图 · {basis('image')}
      <select aria-label="背景图片" value={active?.image ?? ''}
        onChange={event => forms.commit(backgroundChange(project, 'image', event.currentTarget.value))}>
        <option value="">{base ? '无' : '继承 · ' + (inherited('image')?.background?.image ?? '无')}</option>
        {sources.map(path => <option key={path} value={path}>{path}</option>)}
      </select>
    </label>
    {onImportBackground ? <button type="button" disabled={importing} onClick={async () => {
      setImporting(true)
      setImportError('')
      try { await onImportBackground(layer.scope) }
      catch (error) { setImportError(error instanceof Error ? error.message : String(error)) }
      finally { setImporting(false) }
    }}><ImagePlus size={14} />{importing ? '正在导入…' : importError ? '重新导入背景图' : '导入背景图'}</button>
      : !sources.length && <p>可选用工程中的图片文件。</p>}
    <DismissibleError message={importError} onDismiss={() => setImportError('')} />
    <PageTransition key={JSON.stringify([page.transition, reset])} page={page} forms={forms} />
    {project.canvas.states.some(s => s.pageId !== page.id) &&
      <PageRequirements key={JSON.stringify([page.id,page.requires])} project={project} page={page} forms={forms}/>}
  </div>
}

function PageRequirements({ project, page, forms }: { project: ProjectData; page: Page; forms: InspectorForms }) {
  const key = 'requires:' + page.id
  const draft = forms.drafts.get(key)
  const [reset, clear] = useState(0)
  const selected = draft?.data.getAll('states') ?? page.requires?.states ?? []
  const fallback = '请先完成前面的活动。'
  return <details>
    <summary>进入条件 · {selected.length ? selected.length + ' 项' : '不限'}</summary>
    <form key={reset} {...forms.bindForm(key, form => forms.put({
      key, label:'进入条件', pageId:page.id, data:new FormData(form),
      prepare(fields,current) {
        const latest = current.deck.pages.find(p => p.id === page.id)
        if (!latest || JSON.stringify(latest.requires) !== JSON.stringify(page.requires)) throw new Error('进入条件已变化，请重新选择。')
        const states = fields.getAll('states').map(String)
        const match = fields.get('match') === 'any' ? 'any' as const : 'all' as const
        const message = String(fields.get('message')).trim() || fallback
        return [{ op:'page.update', pageId:page.id, patch:{ requires:states.length ? { states, match, message } : null } }]
      },
    }))}>
      <small>从其他页进入前，需在本次阅读中到过指定状态。取消全部勾选即可解除。</small>
      <label className="glx-setting">符合<select name="match" defaultValue={String(draft?.data.get('match') ?? page.requires?.match ?? 'all')}>
        <option value="all">全部状态</option><option value="any">任一状态</option>
      </select></label>
      {project.canvas.states.filter(s => s.pageId !== page.id).map(s => <label key={s.id} style={{display:'block'}}>
        <input type="checkbox" name="states" value={s.id} defaultChecked={selected.includes(s.id)}/>
        {project.deck.pages.find(p => p.id === s.pageId)?.title} · {s.name}
      </label>)}
      <label>未达到时提示<input name="message" placeholder={fallback} defaultValue={String(draft?.data.get('message') ?? page.requires?.message ?? '')}/></label>
      {draft && <div className="glx-inspector__actions">
        <button type="button" onClick={() => { forms.discard(key); clear(n => n+1) }}>取消</button>
        <button type="submit">应用进入条件</button>
      </div>}
    </form>
  </details>
}

function PageTransition({ page, forms }: { page: Page; forms: InspectorForms }) {
  const key = 'transition:' + page.id
  const draft = forms.drafts.get(key)
  const [effect, setEffect] = useState(String(draft?.data.get('effect') ?? page.transition?.effect ?? ''))
  const [reset, clear] = useState(0)
  return <form key={reset} {...forms.bindForm(key, form => forms.put({
    key, label: '页转场', pageId: page.id, data: new FormData(form),
    prepare(fields, current) {
      const latest = current.deck.pages.find(p => p.id === page.id)
      if (!latest || JSON.stringify(latest.transition) !== JSON.stringify(page.transition)) throw new Error('页面或转场已变更，请核对')
      const choice = fields.get('effect')
      const seconds = choice ? readNumber(fields, 'seconds') : 0
      if (seconds < 0) throw new Error('转场时长不能为负')
      const from = fields.get('from'), easing = fields.get('easing')
      const transition: Page['transition'] = choice === 'fade' || choice === 'slide' ? { effect: choice, seconds,
        ...(choice === 'slide' && (from === 'left' || from === 'top' || from === 'bottom') && { from }),
        ...((easing === 'linear' || easing === 'ease' || easing === 'ease-in' || easing === 'ease-in-out') && { easing }) } : undefined
      return [{ op: 'page.update', pageId: page.id, patch: { transition: transition ?? null } }]
    },
  }))}>
    <label className="glx-setting">进入本页<select name="effect" value={effect} aria-label="页面转场" onChange={e => setEffect(e.currentTarget.value)}>
      <option value="">无转场</option><option value="fade">淡入</option><option value="slide">滑入</option>
    </select></label>
    <label className="glx-setting" hidden={!effect}>时长（秒）
      <NumberInput name="seconds" min={0} aria-label="转场时长" defaultValue={String(draft?.data.get('seconds') ?? page.transition?.seconds ?? .4)} />
    </label>
    <label className="glx-setting" hidden={effect !== 'slide'}>滑入方向
      <select name="from" aria-label="滑入方向" defaultValue={String(draft?.data.get('from') ?? page.transition?.from ?? 'right')}>
        <option value="right">从右侧</option><option value="left">从左侧</option>
        <option value="top">从上方</option><option value="bottom">从下方</option>
      </select>
    </label>
    <label className="glx-setting" hidden={!effect}>转场缓动
      <select name="easing" aria-label="转场缓动" defaultValue={String(draft?.data.get('easing') ?? page.transition?.easing ?? 'ease-out')}>
        <option value="ease-out">减速</option><option value="ease-in">加速</option>
        <option value="ease-in-out">先加速再减速</option><option value="linear">匀速</option><option value="ease">自然</option>
      </select>
    </label>
    {draft && <div className="glx-inspector__actions">
      <button type="button" onClick={() => {
        forms.discard(key)
        setEffect(page.transition?.effect ?? '')
        clear(n => n + 1)
      }}>取消</button>
      <button type="submit">应用转场</button>
    </div>}
  </form>
}
