import { componentSurfaces } from '../../../shared/contracts/component-platform/project'
import { PptxImportForm } from './PptxImportForm'
import { Fragment, memo, useCallback, useState } from 'react'
import { applyProductivityPreview, createProductivityPreview, type ProductivityContext, type DesignProductionStep, type ProductivityPreview, type ProductivityPreviewItem, type ProductivityScope, type ColorProperty } from '../../authoring/productivity'
import { cloneReferencePage } from '../../authoring/productivity/referenceClone'
import { StyleRemixForm } from './StyleRemixForm'
import '../designProductionDialog.css'

export interface ProductivityDialogProps {
  pptxOnly?: boolean
  getContext(): ProductivityContext
  getAssetFiles(): Readonly<Record<string, Uint8Array>>
  onCommit(step: DesignProductionStep): boolean | Promise<boolean>
  onClose(): void
}
const PreviewRow = memo(function PreviewRow({ item, request, index, checked, onToggle }: {
  item: ProductivityPreviewItem
  request: ProductivityPreview['request']
  index: number
  checked: boolean
  onToggle(id: string, checked: boolean): void
}) {
  // Keep the object name and web field context visible. The full identity remains in the tooltip.
  const label = item.target.replace(/ \(([^()]+)\)(?= · |$)/g,
    (suffix, id: string) => item.id.split('/').includes(id) ? '' : suffix)
  const showLabel = label !== item.owner && label !== item.oldValue.replace(/\s*\n\s*/g, ' · ')
  // Use the original match boundaries on both sides. Existing copies of the replacement stay unmarked.
  const parts = request.kind === 'text' ? item.oldValue.split(request.find) : null
  const value = (after: boolean) => {
    const text = after ? item.newValue : item.oldValue
    if (!text) return <em>（空）</em>
    if (!parts || request.kind !== 'text') return text
    const match = after ? request.replacement : request.find
    return parts.map((part, i) => <Fragment key={i}>{i > 0 && match && <mark>{match}</mark>}{part}</Fragment>)
  }
  return <li>
    <label className="design-production-dialog__match" title={item.target}>
      <input type="checkbox" aria-description={item.target} checked={checked} onChange={e => onToggle(item.id, e.target.checked)} />
      <span className="design-production-dialog__location">
        <strong>{item.owner}</strong>
        {showLabel && <span>{label}</span>}
        <span>{item.property}</span>
        <small>第 {index + 1} 项</small>
      </span>
      <span className="design-production-dialog__diff">
        <span><small>原值</small><span>{value(false)}</span></span>
        <span><small>新值</small><span>{value(true)}</span></span>
      </span>
    </label>
  </li>
})

export function ProductivityDialog({ pptxOnly = false, getContext, getAssetFiles, onCommit, onClose }: ProductivityDialogProps) {
  const [mode, setMode] = useState<'text' | 'color' | 'clone' | 'remix' | 'pptx'>(pptxOnly ? 'pptx' : 'text')
  const [scope, setScope] = useState<ProductivityScope>('page')
  const [find, setFind] = useState(''); const [replacement, setReplacement] = useState('')
  const [tokenId, setTokenId] = useState(''); const [property, setProperty] = useState<ColorProperty>('text')
  const [sceneId, setSceneId] = useState('')
  const [preview, setPreview] = useState<ProductivityPreview | null>(null)
  const [selected, setSelected] = useState(() => new Set<string>())
  const toggle = useCallback((id: string, checked: boolean) => {
    setSelected(previous => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const context = getContext()
  const reset = () => { setPreview(null); setSelected(new Set()); setMessage('') }
  const generate = () => {
    try {
      const next = createProductivityPreview(getContext(), mode === 'color' ? { kind: 'color', scope, tokenId, property } : { kind: 'text', scope, find, replacement })
      setPreview(next); setSelected(new Set(next.items.map(i => i.id))); setMessage(next.items.length ? '' : '没有需要修改的项目')
    } catch (error) { setMessage(error instanceof Error ? error.message : '无法生成预览') }
  }
  const commit = async () => {
    if (busy) return
    const result = mode === 'clone' ? cloneReferencePage(getContext(), sceneId, getAssetFiles()) : preview ? applyProductivityPreview(getContext(), preview, [...selected]) : null
    if (!result) return
    if (!result.ok) { setMessage(result.reason); return }
    if (!result.step) { setMessage('请至少勾选一项'); return }
    setBusy(true)
    try { if (await onCommit(result.step)) onClose(); else setMessage('未能提交，请重新预览后重试') }
    catch (error) { setMessage(error instanceof Error ? error.message : '未能提交') }
    finally { setBusy(false) }
  }
  return <div className="modal-backdrop"><section className="design-production-dialog design-production-dialog--productivity" role="dialog" aria-modal="true" aria-label={pptxOnly ? '导入 PPT' : '设计生产力'}>
    <header>
      <h2>{pptxOnly ? '导入 PPT' : '设计生产力'}</h2>
      {!pptxOnly && <label>操作 <select aria-label="生产力操作" value={mode} disabled={busy} onChange={e => { setMode(e.target.value as typeof mode); reset() }}><option value="text">批量查找替换</option><option value="color">应用项目色</option><option value="clone">克隆参考页</option><option value="remix">样板改写</option><option value="pptx">导入 PPTX</option></select></label>}
    </header>
    <div className="design-production-dialog__body">
      {mode === 'pptx' ? <PptxImportForm getContext={getContext} getAssetFiles={getAssetFiles} onCommit={onCommit} onClose={onClose} /> : mode === 'remix' ? <StyleRemixForm getContext={getContext} getAssetFiles={getAssetFiles} onCommit={onCommit} onClose={onClose} onBusyChange={setBusy} /> : mode === 'clone' ? <><p>复制本工程的演示页及其可编辑内容；生成独立对象与展示状态，一次撤销恢复。</p><label>参考页 <select aria-label="参考页" value={sceneId} onChange={e => setSceneId(e.target.value)}><option value="">选择参考页</option>{componentSurfaces(context.document).filter(s => s.kind === 'slide').map(surface => <option key={surface.id} value={surface.id}>{surface.title}</option>)}</select></label></> : <>
        <label>范围 <select aria-label="修改范围" value={scope} onChange={e => { setScope(e.target.value as ProductivityScope); reset() }}>
          <option value="page">当前页</option>
          <option value="surface">当前页和共享层</option>
          <option value="course">整课</option>
        </select></label>
        <p>{scope === 'course' ? '包含整课共享层和各页的展示状态。' : '当前页指正在编辑的演示页、文档或空间。'}</p>
        {mode === 'text' ? <div className="design-production-dialog__fields"><label>查找 <input aria-label="查找文字" value={find} onChange={e => { setFind(e.target.value); reset() }} /></label><label>替换为 <input aria-label="替换文字" value={replacement} onChange={e => { setReplacement(e.target.value); reset() }} /></label><p>精确匹配可编辑文字。替换内容留空可删除匹配文字，代码和跳转链接保持原样。</p></div> : <div className="design-production-dialog__fields"><label>项目色 <select aria-label="项目色" value={tokenId} onChange={e => { setTokenId(e.target.value); reset() }}><option value="">选择项目色</option>{(context.document.designTokens?.colors ?? []).map(t => <option key={t.id} value={t.id}>{t.label} · {t.color}</option>)}</select></label><label>颜色属性 <select aria-label="颜色属性" value={property} onChange={e => { setProperty(e.target.value as ColorProperty); reset() }}><option value="text">文字</option><option value="fill">填充</option><option value="stroke">边框</option><option value="background">背景 / 高亮</option><option value="all">全部颜色属性</option></select></label><p>应用实际色值；以后修改项目色不会自动改动对象。</p></div>}
        <button type="button" onClick={generate}>预览修改</button>
        {preview && <div className="design-production-dialog__preview">
          <div className="design-production-dialog__selection">
            <strong>已选 {selected.size} / {preview.items.length} 项</strong>
            <button type="button" onClick={() => setSelected(new Set(preview.items.map(i => i.id)))}>全选</button>
            <button type="button" onClick={() => setSelected(new Set())}>全不选</button>
          </div>
          <ul>{preview.items.map((item, index) => <PreviewRow key={item.id}
            item={item} request={preview.request} index={index} checked={selected.has(item.id)} onToggle={toggle}
          />)}</ul>
          {preview.unsupported.length > 0 && <details>
            <summary>保留不修改的内容（{preview.unsupported.length}）</summary>
            <ul>{preview.unsupported.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
          </details>}
        </div>}
      </>}
    </div>
    <footer>
      {message && <p role="status">{message}</p>}
      {mode !== 'remix' && mode !== 'pptx' && <button className="design-production-dialog__submit" type="button" onClick={commit}
        disabled={busy || (mode === 'clone' ? !sceneId : !preview || !selected.size)}>
        {mode === 'clone' ? '克隆参考页' : '应用勾选项'}
      </button>}
      <button type="button" onClick={onClose} disabled={busy}>取消</button>
    </footer>
  </section></div>
}

