import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, Maximize2, RefreshCw, Settings2, Sparkles, Square, X } from 'lucide-react'
import type { ImageEditorRequest, ImageResultOwner } from '../../../shared/workbench/imageResultsDesktop'
import { disclosedExecutionSettings, type DisclosedExecutionSettings } from '../../../shared/workbench/executionDesktop'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { DismissibleError } from '../../ui/DismissibleError'
import { elementCards } from '../../workbench/elementCards/elementCardController'
import type { MediaInput } from './MediaEditContext'
import './ImageGeneration.css'

export type ImageExpansion = { left: number; right: number; top: number; bottom: number }
export interface ImageGenerationProps {
  documentId: string
  label: string
  version: string
  disabled?: boolean
  context?: string
  initialPrompt?: string
  /** Source and optional white-on-black selection are PNGs at the current draft resolution. */
  snapshot(): Promise<{ image: Uint8Array; mask?: Uint8Array; width: number; height: number }>
  onReady?(file: MediaInput): void
  onApply(file: MediaInput, expansion?: ImageExpansion): Promise<void>
}

type Mode = ImageEditorRequest['mode']
const modes: Record<Mode, { label: string; hint: string }> = {
  retouch: { label: '重绘', hint: '先涂选可只改局部。例如，把衣服改成蓝色。' },
  remove: { label: '消除', hint: '涂选要消除的区域，或描述要移除的内容。' },
  cutout: { label: '抠图', hint: '可涂选或说明要保留的主体，其余区域变透明。' },
  expand: { label: '扩图', hint: '向四周延展，原图保留在中央。可描述要补出的景物。' },
  style: { label: '换风格', hint: '例如，改成水彩插画。如已涂选，只改变选区内的画风。' },
  generate: { label: '按课件生成', hint: '描述要绘制的内容，新图只参考文字。' },
}
const billing = { metered: '按量付费', 'token-plan': 'Token Plan', prepaid: '预付费', subscription: '订阅', unknown: '计费未知' }
type Candidate = {
  owner: ImageResultOwner & { resourceId: string }
  mode: Mode
  width: number
  height: number
  version: string
  stopped: boolean
  expansion?: ImageExpansion
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export function ImageGeneration(props: ImageGenerationProps) {
  const { directory } = useWorkspaceMediaSource()
  return <EditorSession key={JSON.stringify([props.documentId, directory])} {...props} directory={directory} />
}

function EditorSession(props: ImageGenerationProps & { directory: string | null }) {
  const { documentId, label, version, directory, disabled, initialPrompt, onApply } = props
  const [mode, setMode] = useState<Mode>('retouch')
  const [quality, setQuality] = useState<ImageEditorRequest['quality']>('auto')
  const [expandPercent, setExpandPercent] = useState(20)
  const [prompt, setPrompt] = useState(initialPrompt ?? '')
  const [settings, setSettings] = useState<DisclosedExecutionSettings>()
  const [issue, setIssue] = useState('')
  const [generating, setGenerating] = useState(false)
  const [active, setActive] = useState<ImageResultOwner>()
  const [stopping, setStopping] = useState(false)
  const [applying, setApplying] = useState(false)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState<{ candidate: Candidate; file: MediaInput; url: string }>()
  const [applied, setApplied] = useState<Candidate>()
  const [saved, setSaved] = useState<Candidate>()
  const current = useRef(props)
  const mounted = useRef(false)
  const settingsTicket = useRef(0)
  const conversation = useRef<Pick<ImageResultOwner, 'workspaceId' | 'conversationId'> | undefined>(undefined)
  const unsubscribe = useRef<(() => void) | undefined>(undefined)
  const notifyFirst = useRef<Candidate | undefined>(undefined)
  const input = useRef<HTMLTextAreaElement>(null)
  const lightbox = useRef<HTMLDialogElement>(null)
  const api = window.desktopAPI?.imageResults
  const settingsApi = window.desktopAPI?.executionSettings
  const route = settings?.roles[mode === 'generate' ? 'imageGenerate' : 'imageEdit']
  const context = (props.context?.trim() || label).slice(0, 4000)
  const candidate = candidates[index]
  const shown = candidate && preview?.candidate === candidate ? preview : undefined
  const stale = Boolean(candidate && version !== candidate.version)

  async function refreshSettings() {
    if (!settingsApi) return
    const ticket = ++settingsTicket.current
    try {
      const result = await settingsApi.read()
      if (mounted.current && ticket === settingsTicket.current) setSettings(disclosedExecutionSettings(result))
    } catch (error) {
      if (mounted.current && ticket === settingsTicket.current) { setSettings(undefined); setIssue(message(error)) }
    }
  }

  useLayoutEffect(() => { current.current = props })
  useLayoutEffect(() => {
    mounted.current = true
    void refreshSettings()
    const refresh = () => void refreshSettings()
    window.addEventListener('focus', refresh)
    return () => { mounted.current = false; unsubscribe.current?.(); window.removeEventListener('focus', refresh) }
  }, [settingsApi])
  useLayoutEffect(() => {
    if (initialPrompt === undefined) return
    setPrompt(initialPrompt)
    if (initialPrompt) input.current?.focus()
  }, [initialPrompt])

  // Keep the gallery as small job references. Only the displayed result needs full-resolution bytes.
  useEffect(() => {
    if (!candidate || !api) return
    let live = true, url: string | undefined
    setPreview(undefined)
    void api.preview(candidate.owner).then(({ bytes, mimeType }) => {
      if (!live) return
      const suffix = mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6)
      const file = { name: `${modes[candidate.mode].label}-${index + 1}.${suffix}`, mimeType, bytes }
      url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: mimeType }))
      setPreview({ candidate, file, url })
      if (candidate === notifyFirst.current && !candidate.stopped && current.current.version === candidate.version) {
        notifyFirst.current = undefined
        current.current.onReady?.(file)
      }
    }).catch(error => { if (live) setIssue(message(error)) })
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [api, candidate, index])

  const generate = async () => {
    if (generating || disabled) return
    setIssue('')
    const execution = window.desktopAPI?.execution
    if (!api?.fromEditor || !execution) { setIssue('请在工作台中使用图像生成功能。'); return }
    if (!route) { setIssue(`请在「模型与连接」配置${mode === 'generate' ? '生图' : '改图'}模型。`); return }
    const actionId = crypto.randomUUID()
    const instruction = prompt.trim()
    setGenerating(true); setStopping(false)
    try {
      const source = mode === 'generate' ? undefined : await props.snapshot()
      if (!mounted.current) return
      if (mode === 'remove' && !source?.mask && !instruction) throw new Error('请先涂选或说明要消除的对象。')
      if (!conversation.current) {
        const { workspace } = await execution.workspace(directory)
        if (!mounted.current) return
        const name = (label || '图片编辑').slice(0, 120)
        const { conversationId } = await execution.createConversation(workspace.workspaceId, name, undefined, { kind: 'element', documentId, label: name })
        conversation.current = { workspaceId: workspace.workspaceId, conversationId }
      }
      if (!mounted.current) return
      if (current.current.version !== version || current.current.disabled) throw new Error('画面已变化，请检查当前画面后再生成。')
      const { workspaceId, conversationId } = conversation.current
      unsubscribe.current = api.subscribe(event => {
        if (event.workspaceId !== workspaceId || event.conversationId !== conversationId || event.runId !== `image-result:${actionId}`) return
        if (mounted.current) setActive(event.job.status === 'preparing' || event.job.status === 'running'
          ? { workspaceId, conversationId, runId: event.runId, jobId: event.job.jobId } : undefined)
      })
      const { job, runId } = await api.fromEditor({
        workspaceId, conversationId, documentId, actionId, mode, quality,
        prompt: mode === 'generate' ? [instruction, context && '课件参考文字\n' + context].filter(Boolean).join('\n') : instruction,
        image: source?.image.slice(), mask: mode === 'expand' ? undefined : source?.mask?.slice(),
        expandPercent: mode === 'expand' ? expandPercent : undefined,
        route: { connectionId: route.connectionId, connectionRevision: route.connectionRevision, model: route.model },
      })
      if (!mounted.current) return
      if (!job.resources.length) throw new Error(job.failure?.message || (job.stopped ? '已停止生成。' : '没有收到图片，请检查模型配置。'))
      const results = job.resources.map(({ resourceId, width, height }) => {
        const x = source ? (width - source.width) / 2 : 0
        const y = source ? (height - source.height) / 2 : 0
        return {
          mode, version, width, height, stopped: job.stopped,
          expansion: mode === 'expand' ? { left: x, right: x, top: y, bottom: y } : undefined,
          owner: { workspaceId, conversationId, runId, jobId: job.jobId, resourceId },
        }
      })
      notifyFirst.current = results[0]
      setCandidates(previous => [...previous, ...results])
      setIndex(candidates.length)
    } catch (error) {
      if (mounted.current) { setIssue(message(error)); void refreshSettings() }
    } finally {
      unsubscribe.current?.(); unsubscribe.current = undefined
      if (mounted.current) { setGenerating(false); setStopping(false); setActive(undefined) }
    }
  }

  const stop = async () => {
    if (!active || !api || stopping) return
    setStopping(true)
    try {
      const result = await api.stop(active)
      if (mounted.current && result.job.failure) setIssue(result.job.failure.message)
    } catch (error) { if (mounted.current) { setIssue(message(error)); setStopping(false) } }
  }
  const apply = async () => {
    if (!shown || stale || disabled || applying || candidate.stopped) return
    setIssue(''); setApplying(true)
    try { await onApply(shown.file, candidate.expansion); if (mounted.current) setApplied(candidate) }
    catch (error) { if (mounted.current) setIssue(message(error)) }
    finally { if (mounted.current) setApplying(false) }
  }
  const save = async () => {
    if (!shown) return
    const { name, bytes, mimeType } = shown.file
    const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png'
    setIssue('')
    try {
      const result = await window.desktopAPI.exportBinary({ suggestedName: name, extension, bytes })
      if (mounted.current && result) setSaved(candidate)
    } catch (error) { if (mounted.current) setIssue(message(error)) }
  }

  return <section className="image-generation" aria-label="AI 改图">
    <div className="image-generation__row">
      <strong><Sparkles size={14} aria-hidden /> AI 改图</strong>
      <button type="button" title="重新读取当前模型" aria-label="刷新图片模型" onClick={() => void refreshSettings()}><RefreshCw size={13} /></button>
      {elementCards.openModelSettings && <button type="button" onClick={() => elementCards.openModelSettings?.()}><Settings2 size={13} /> 模型设置</button>}
    </div>
    <div className="image-generation__modes" role="group" aria-label="改图方式">
      {(Object.keys(modes) as Mode[]).map(key => <button type="button" key={key} aria-pressed={mode === key}
        disabled={generating} onClick={() => { setMode(key); setIssue('') }}>{modes[key].label}</button>)}
    </div>
    {mode === 'expand' && <label className="image-generation__row">每边扩展
      <input type="range" min={5} max={50} step={5} value={expandPercent} onChange={e => setExpandPercent(+e.target.value)} />
      <output>{expandPercent}%</output>
    </label>}
    {mode === 'generate' && context && <details><summary>课件参考文字</summary><p>{context}</p></details>}
    <textarea ref={input} aria-label="描述希望生成的图片" placeholder={modes[mode].hint} rows={3} value={prompt} maxLength={26000}
      onChange={e => setPrompt(e.target.value)} />
    <div className="image-generation__row">
      <select aria-label="生成画质" value={quality} onChange={e => setQuality(e.target.value as ImageEditorRequest['quality'])}>
        <option value="auto">自动画质</option><option value="low">草图</option><option value="medium">标准</option><option value="high">精细</option>
      </select>
      {generating ? <button type="button" disabled={!active || stopping} onClick={() => void stop()}>
        <Square size={12} />{stopping ? '正在停止' : active ? '停止生成' : '准备中…'}</button>
        : <button type="button" className="image-generation__primary" disabled={disabled || applying || (!prompt.trim() && (mode === 'retouch' || mode === 'style'))}
          onClick={() => void generate()}><Sparkles size={14} />生成候选图</button>}
    </div>
    <small>{route ? `${route.model} · ${billing[route.billingKind]}` : `请设置${mode === 'generate' ? '生图' : '改图'}模型`}
      {mode === 'generate' ? ' · 发送参考文字' : mode === 'expand' ? ' · 发送当前画面' : ' · 发送当前画面及选区'}</small>
    <DismissibleError message={issue} onDismiss={() => setIssue('')} />
    {candidate && <div className="image-generation__candidate">
      <div className="image-generation__row">
        <strong>候选图 {index + 1}/{candidates.length}</strong>
        <small>{candidate.width} × {candidate.height}</small>
        {shown && <button type="button" aria-label="放大查看候选图" onClick={() => lightbox.current?.showModal()}><Maximize2 size={13} /></button>}
        {candidates.length > 1 && <>
          <button type="button" aria-label="上一张候选图" disabled={!index} onClick={() => setIndex(index - 1)}><ChevronLeft size={14} /></button>
          <button type="button" aria-label="下一张候选图" disabled={index === candidates.length - 1} onClick={() => setIndex(index + 1)}><ChevronRight size={14} /></button>
        </>}
      </div>
      {shown ? <>
        <img alt={modes[candidate.mode].label + '候选图'} src={shown.url} onClick={() => lightbox.current?.showModal()} />
        <dialog className="image-generation__lightbox" ref={lightbox} aria-label="候选图预览"
          onKeyDown={event => event.stopPropagation()} onClick={() => lightbox.current?.close()}>
          <button type="button" aria-label="关闭大图"><X size={16} /></button>
          <img alt={modes[candidate.mode].label + '大图'} src={shown.url} />
        </dialog>
      </> : <small>读取候选图…</small>}
      <small role="status">{applied === candidate ? '已应用到当前草稿，可继续手动编辑。'
        : candidate.stopped ? '生成已停止，晚到的结果可单独导出。'
        : stale ? '画面已变化，此候选仅可导出。请基于新画面重新生成。' : '应用后可继续手动编辑。'}</small>
      <div className="image-generation__row">
        <button type="button" disabled={!shown} onClick={() => void save()}><Download size={13} />{saved === candidate ? '再次导出' : '单独导出'}</button>
        <button type="button" className="image-generation__primary"
          disabled={disabled || applying || !shown || stale || candidate.stopped || applied === candidate}
          onClick={() => void apply()}><Check size={14} />{applying ? '应用中…' : '应用到草稿'}</button>
      </div>
    </div>}
  </section>
}
