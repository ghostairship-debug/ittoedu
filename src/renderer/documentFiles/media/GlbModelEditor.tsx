import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Box, Focus, RotateCcw } from 'lucide-react'
import type { MediaFileOperation } from '../../../shared/workbench/mediaFiles'
import { createGlbViewport, type GlbNode, type GlbViewport } from './glbViewport.js'
import './glbModelEditor.css'

interface Props {
  bytes: Uint8Array
  disabled: boolean
  apply(operation: MediaFileOperation): void
  onGesture(active: boolean): void
  onInputDraft(input: HTMLInputElement | null): void
}

const axes = ['X', 'Y', 'Z'] as const
const display = (value: number) => Number(value.toPrecision(7)).toString()
const message = (error: unknown) => error instanceof Error ? error.message : '无法读取当前模型。'

function Coordinate({ axis, value, disabled, change, onInputDraft }: {
  axis: string; value: number; disabled: boolean; change(value: number): void
  onInputDraft: Props['onInputDraft']
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <label className="glb-editor__axis" data-axis={axis}>{axis}
    <input aria-label={`位置 ${axis}`} type="number" step="any" value={draft ?? display(value)} disabled={disabled}
      data-pending={draft !== null || undefined}
      onChange={event => { setDraft(event.currentTarget.value); onInputDraft(event.currentTarget) }}
      onBlur={event => {
        const next = event.currentTarget.valueAsNumber
        onInputDraft(null)
        if (draft !== null && Number.isFinite(next) && next !== value) change(next)
        setDraft(null)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); onInputDraft(null); setDraft(null) }
        if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
      }} />
  </label>
}

export default function GlbModelEditor({ bytes, disabled, apply, onGesture, onInputDraft }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const viewport = useRef<GlbViewport | null>(null)
  const [nodes, setNodes] = useState<GlbNode[]>([])
  const [selection, select] = useState<GlbNode | null>(null)
  const [plane, setPlane] = useState<'view' | 'horizontal'>('view')
  const [issue, setIssue] = useState('')
  const [loading, setLoading] = useState(true)
  const update = useRef(apply)
  update.current = apply

  useLayoutEffect(() => {
    const node = canvas.current
    if (!node) return
    let live = true
    try {
      const view = createGlbViewport(node, {
        onNodes: items => { if (live) setNodes(items) },
        onSelect: item => { if (live) { select(item); setIssue('') } },
        onMove: (node, translation) => { if (live) update.current({ type: 'glb.move', node, translation }) },
        onIssue: reason => { if (live) setIssue(reason) },
        onGesture,
      })
      viewport.current = view
      return () => { live = false; viewport.current = null; view.dispose() }
    } catch (error) { setLoading(false); setIssue(message(error)) }
  }, [onGesture])

  useEffect(() => {
    const view = viewport.current
    if (!view) return
    let current = true
    setLoading(true)
    setIssue('')
    view.setEnabled(false)
    void view.load(bytes).catch(error => {
      if (current) { setIssue(message(error)); setNodes([]); select(null) }
    }).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [bytes])

  const locked = disabled || loading
  useLayoutEffect(() => { viewport.current?.setEnabled(!locked) }, [locked])
  const change = (index: number, value: number) => {
    if (!selection || selection.reason || locked) return
    const translation: [number, number, number] = [...selection.translation]
    translation[index] = value
    apply({ type: 'glb.move', node: selection.node, translation })
  }

  return <div className="glb-editor">
    <div className="glb-editor__tools document-toolbar" role="toolbar" aria-label="三维模型工具">
      <label><Box size={16} aria-hidden="true" /> 对象
        <select aria-label="模型节点" disabled={locked || !nodes.length} value={selection?.node ?? ''}
          onChange={event => viewport.current?.select(event.target.value === '' ? null : Number(event.target.value))}>
          <option value="">点击模型选择</option>
          {nodes.map(item => <option key={item.node} value={item.node}>{item.name} · {item.node + 1}</option>)}
        </select>
      </label>
      <span className="document-toolbar__divider" />
      <label>拖动平面
        <select value={plane} disabled={locked} onChange={event => {
          const value = event.target.value === 'horizontal' ? 'horizontal' : 'view'
          setPlane(value)
          viewport.current?.setPlane(value)
        }}>
          <option value="view">平行视图</option><option value="horizontal">水平面</option>
        </select>
      </label>
      <div className="glb-editor__axes" role="group" aria-label="相对父对象的位置" title="相对父对象的位置">
        {axes.map((axis, index) => <Coordinate key={axis + ':' + (selection?.node ?? '')} axis={axis}
          onInputDraft={onInputDraft}
          value={selection?.translation[index] ?? 0} disabled={!selection || !!selection.reason || locked}
          change={value => change(index, value)} />)}
      </div>
      <span className="glb-editor__camera">
        <button type="button" disabled={!selection || locked} onClick={() => viewport.current?.focus()}><Focus size={15} />聚焦对象</button>
        <button type="button" disabled={locked} onClick={() => viewport.current?.reset()}><RotateCcw size={15} />复位视角</button>
      </span>
    </div>
    <div className="glb-editor__view">
      <canvas ref={canvas} aria-label="三维模型" tabIndex={0} onPointerDownCapture={event => {
        const field = event.currentTarget.closest('.glb-editor')?.querySelector<HTMLInputElement>('input[data-pending]:focus')
        if (field) { event.preventDefault(); event.stopPropagation(); field.blur() }
      }} />
      <DismissibleError className="glb-editor__message" message={issue || selection?.reason} onDismiss={() => setIssue('')} />
      {loading && !nodes.length && <p className="glb-editor__message" role="status">正在读取模型…</p>}
    </div>
    <div className="glb-editor__tips">
      <span>拖动物体移动 · 拖动空白处旋转 · 滚轮缩放</span>
      <span>保存将更新原模型。保留原件请用“另存为”。</span>
    </div>
  </div>
}
