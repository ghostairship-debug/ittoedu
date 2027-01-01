import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { timelineSnapshot } from '../studioDraftReferences'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, Check, Clapperboard, Copy, Download, FileArchive, Film, ImagePlus, MessageSquarePlus, Pause, Play, Redo2, RotateCcw, Scissors, SlidersHorizontal, Square, Trash2, Undo2 } from 'lucide-react'
import { DismissibleError } from '../../ui/DismissibleError'
import { useWorkbenchSurface } from '../../lessonWorkspace/view/WorkbenchSurface'
import { StudioToolbar } from './StudioToolbar'
import { StudioClip } from './StudioClip'
import type { AddMediaClip } from '../attachments/AttachmentComposer'
import { StudioZoom, useStudioViewport } from './StudioViewport'
import { archiveStory, emptyStory, frameSizes, hasShotLength, maxRate, minRate, shotSeconds, sourceAt, maxShots, maxSources, minSeconds, moveShot, openStoryArchive, storyboardTypes, storyPrompt, storyTime, storyTimeline, validateStory, type Story, type StoryProject, type StoryShot } from './storyboard'
import { importVtt, splitCaptions, writeVtt } from './storyboardCaptions'
import { arrangeEditList, readEditList, writeEditList } from './storyboardEditList'
import { loadDesign } from './designStorage'
import { designPng } from './designRender'
import { readStoryDraft, saveStoryDraft, type StoryDraft } from './storyboardStorage'
import { inspectShot, playStory, preparePreview, webmSupported } from './storyboardMedia'
import { storyboardEvidence } from './storyboardEvidence'
import { StudioObjectAi, studioSelectionSnapshot } from './StudioObjectAi'
import { applyStoryboard, applyTimeline, boardFacts, boardRequest, resolveClip, resolveTimeline, singleShot, storyboardProposal, timelineHint, timelineItem, timelineSummary } from './storyboardAi'
import './studio.css'
import './studioStoryboard.css'

interface Props {
  workspaceId: string
  onInsert?(text: string): void
  onInsertMedia?: AddMediaClip
  embedded?: {
    initial: StoryProject
    update(project: StoryProject): Promise<void>
    close(): void
  }
}

const message = (error: unknown) => error instanceof Error ? error.message : '无法完成分镜操作。'
const round = (s: number) => Math.round(s * 1000) / 1000

function Seconds({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number; onChange(s: number): void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  return <label>{label}<input type="number" step="0.1" value={draft} min={min} max={max}
    onChange={e => setDraft(e.target.value)}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
      if (e.key === 'Enter') e.currentTarget.blur()
      if (e.key !== 'Escape' || draft === String(value)) return
      e.preventDefault(); e.stopPropagation()
      setDraft(String(value))
      e.currentTarget.select()
    }}
    onBlur={() => {
      if (draft === String(value)) return
      const next = draft.trim() && Number.isFinite(Number(draft)) ? Math.min(max, Math.max(min, round(Number(draft)))) : value
      setDraft(String(next))
      if (next !== value) onChange(next)
    }}/></label>
}

function ShotPanel({ shot, index, count, splitAt, crowded, onPatch, onMove, onSplit }: {
  shot: StoryShot; index: number; count: number; splitAt: number; crowded: boolean
  onPatch(patch: Partial<StoryShot>, typing?: boolean): string | undefined
  onMove(to: number): void; onSplit(): void
}) {
  const isVideo = shot.duration !== null
  const rate = shot.rate ?? 1
  const cues = shot.cues ?? []
  return <aside className="story-inspector">
    <div className="studio-row story-inspector-title">
      <strong>镜头 {index + 1}</strong><span>{storyTime(shotSeconds(shot))}</span>
    </div>
    <p title={shot.name}>{shot.name}</p>
    <div className="story-fields">
      {isVideo && <Seconds label="入点（秒）" min={0} max={shot.end - minSeconds * rate} value={shot.start} onChange={start => onPatch({ start })}/>}
      <Seconds label={isVideo ? '出点（秒）' : '停留时长（秒）'} min={shot.start + minSeconds * rate} max={shot.duration ?? 3600}
        value={shot.end} onChange={end => onPatch({ end })}/>
    </div>
    {isVideo && <div className="story-fields">
      <Seconds label="播放倍速" min={minRate} max={Math.min(maxRate, (shot.end - shot.start) / minSeconds)} value={rate} onChange={rate => onPatch({ rate })}/>
      <Seconds label="音量（%）" min={0} max={100} value={round((shot.volume ?? 1) * 100)} onChange={value => onPatch({ volume: value / 100 })}/>
    </div>}
    {isVideo && <div className="studio-row">
      <label><input type="checkbox" checked={shot.muted} onChange={e => onPatch({ muted: e.target.checked })}/> 静音</label>
      <button type="button" disabled={shot.start === 0 && shot.end === shot.duration}
        onClick={() => onPatch({ start: 0, end: shot.duration! })}><RotateCcw size={13}/>恢复全片</button>
    </div>}
    <label>画面适配<select value={shot.fit} onChange={event => onPatch({ fit: event.target.value as StoryShot['fit'] })}>
      <option value="contain">完整显示</option><option value="cover">裁切铺满</option>
    </select></label>
    <label>镜头字幕<textarea maxLength={300} rows={4} value={shot.caption} placeholder="在这段画面底部显示…" onChange={e => onPatch({ caption: e.target.value }, true)}/></label>
    {!!cues.length && <details className="story-cues">
      <summary>分时字幕（{cues.length}）</summary>
      <small>{isVideo ? '按原片秒数设置，裁掉的区间不显示。' : '按本镜停留秒数设置。'}</small>
      {cues.map((cue, i) => {
        const update = (change: Partial<typeof cue>, typing = false) =>
          onPatch({ cues: cues.map((item, n) => n === i ? { ...item, ...change } : item) }, typing)
        return <div key={i}>
          <div className="story-fields">
            <Seconds label="字幕开始" min={0} max={cue.end - .001} value={cue.start} onChange={start => update({ start })}/>
            <Seconds label="字幕结束" min={cue.start + .001} max={shot.duration ?? 3600} value={cue.end} onChange={end => update({ end })}/>
          </div>
          <label>字幕 {i + 1}<textarea aria-label={`字幕 ${i + 1}`} rows={2} value={cue.text} onChange={event => update({ text: event.target.value }, true)}/></label>
          <button type="button" onClick={() => onPatch({ cues: cues.filter((_, n) => n !== i) })}>删除字幕 {i + 1}</button>
        </div>
      })}
    </details>}
    {crowded && <small role="status">字幕占画面较多，建议减少换行或分到多个镜头。</small>}
    <div className="story-actions">
      <button type="button" onClick={() => onMove(index - 1)} disabled={!index}><ArrowLeft size={15}/>前移</button>
      <button type="button" onClick={() => onMove(index + 1)} disabled={index >= count - 1}>后移<ArrowRight size={15}/></button>
      <button type="button" onClick={onSplit} title="将播放头移至镜头中间进行分割"
        disabled={count >= maxShots || !hasShotLength(shot.start, splitAt, rate) || !hasShotLength(splitAt, shot.end, rate)}><Scissors size={15}/>分割</button>
    </div>
  </aside>
}

async function saveFile(story: Story, extension: 'webm' | 'zip' | 'vtt' | 'csv', bytes: Uint8Array, originalName?: string) {
  if (!window.desktopAPI) throw new Error('请在桌面版果铃中导出文件。')
  const name = (originalName?.replace(/\.vtt$/i, '') || story.title.trim()).replace(/[\\/:*?"<>|]/g, '_') || '未命名分镜'
  return window.desktopAPI.exportBinary({ extension, bytes, suggestedName: name + '.' + extension })
}

type Job = '正在导出字幕' | '正在导出剪辑表' | '正在导入' | '正在预览' | '正在合成' | '正在打包'
type Snapshot = { project: StoryProject; time: number; selection: string[] }
type EditList = ReturnType<typeof arrangeEditList> & { sources: StoryProject['media']; images: Record<string, string> }

export function StudioStoryboard(props: Props) {
  return <WorkspaceStoryboard key={props.workspaceId} {...props} />
}

function WorkspaceStoryboard({ workspaceId, onInsert, onInsertMedia, embedded }: Props) {
  const [clipOpen, setClipOpen] = useState<boolean>()
  const surface = useWorkbenchSurface()
  const inspectorHost = embedded ? null : surface?.storyboardInspectorHost
  const initial = embedded?.initial
  const [project, setProject] = useState<StoryProject>(emptyStory)
  const [posters, setPosters] = useState<Record<string, string>>({})
  const [cursor, setCursor] = useState(0)
  // The playhead selects one shot by default. An explicit set keeps the first
  // selected ID as the anchor for extending the range in either direction.
  const [selection, setSelection] = useState<string[]>([])
  const [audioShot, setAudioShot] = useState<StoryShot>()
  const [crowded, setCrowded] = useState(false)
  const [localPanel, setLocalPanel] = useState(true)
  const panel = inspectorHost ? surface?.inspectorVisible : localPanel
  const [job, setJob] = useState<Job | ''>('')
  const [ready, setReady] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [saved, setSaved] = useState(false)
  const [status, setStatus] = useState('')
  const [pendingVtt, setPendingVtt] = useState<ReturnType<typeof importVtt>>()
  const [pendingList, setPendingList] = useState<EditList>()
  const exportedShots = useRef<StoryShot[]>(undefined)
  const [confirm, setConfirm] = useState<StoryProject>()
  const draft = useRef<StoryDraft>({ ...project, revision: null })
  const operation = useRef<AbortController | null>(null)
  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[]; editing?: string }>({ undo: [], redo: [] })
  const canvas = useRef<HTMLCanvasElement>(null)
  const editor = useRef<HTMLElement>(null)
  const timeline = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLInputElement>(null), open = useRef<HTMLInputElement>(null)
  const subtitles = useRef<HTMLInputElement>(null)
  const editList = useRef<HTMLInputElement>(null)
  const dragging = useRef<number | null>(null)
  const { story, media } = project
  const boardReference = useMemo(() => ({
    version: crypto.randomUUID(), data: storyPrompt(story), compact: boardFacts(story, true), single: singleShot(story),
  }), [project])
  const rows = storyTimeline(story.shots), total = rows.at(-1)?.end ?? 0
  const position = cursor >= total - .00001 ? rows.length - 1 : rows.findIndex(row => cursor < row.end - .00001)
  const current = rows[position]
  const shot = current?.shot
  const chosen = shot && selection.includes(shot.id) ? story.shots.filter(s => selection.includes(s.id)) : shot ? [shot] : []
  const multi = chosen.length > 1
  const [width, height] = frameSizes[story.ratio]
  const view = useStudioViewport(shot ? story.ratio : undefined, width, height)
  const busy = !!job || !!confirm || !!pendingVtt || !!pendingList || !ready
  const playing = job === '正在预览' || job === '正在合成'
  const visible = !!embedded || !surface || (surface.mode === 'studio' && surface.section === 'storyboard')

  // Studio tabs stay mounted behind other documents. Pause only an interactive preview.
  useLayoutEffect(() => {
    if (!visible && job === '正在预览') operation.current?.abort()
  }, [visible, job])

  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal
    const source = initial ? Promise.resolve({ ...initial, revision: null }) : readStoryDraft(workspaceId)
    void source.then(async data => {
      if (signal.aborted) return
      draft.current = data
      setProject(data)
      setReady(true)
      setSaved(true)
      for (const [id, file] of data.media) {
        const { poster } = await inspectShot(file, data.story.shots.find(s => s.asset === id)!.name, signal)
        if (!signal.aborted) setPosters(prev => ({ ...prev, [id]: poster }))
      }
    }).catch(e => { if (!signal.aborted) { setLoadFailed(true); setError(message(e)) } })
    return () => { controller.abort(); operation.current?.abort() }
  }, [workspaceId, initial, loadAttempt])

  const previewAt = current ? Math.max(shot.start, Math.min(shot.end - .001, sourceAt(shot, cursor - current.start))) : 0
  const previewSource = shot && media.get(shot.asset)
  const from = shot?.duration ? previewAt : 0
  const renderPreview = useRef<Awaited<ReturnType<typeof preparePreview>> | null>(null)
  const selected = useRef({ shot, previewAt })
  useLayoutEffect(() => {
    selected.current = { shot, previewAt }
    if (!visible || !canvas.current || !previewSource || playing) return
    const abort = new AbortController()
    const target = canvas.current
    const timer = window.setTimeout(() => {
      void preparePreview(previewSource, from, abort.signal).then(render => {
        if (abort.signal.aborted) return
        renderPreview.current = render
        setCrowded(render(target, selected.current.shot, selected.current.previewAt))
      }).catch(e => { if (!abort.signal.aborted) setError(message(e)) })
    }, 35)
    return () => { clearTimeout(timer); abort.abort(); renderPreview.current = null }
  }, [previewSource, from, playing, visible])
  useLayoutEffect(() => {
    selected.current = { shot, previewAt }
    setCrowded(!!(shot && canvas.current && !playing && renderPreview.current?.(canvas.current, shot, previewAt)))
  }, [shot, width, height, playing, previewAt])
  useEffect(() => {
    timeline.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [position])

  function commit(next: StoryProject, time: number, editing?: string, restore = false) {
    const before = draft.current
    try {
      const checked = validateStory(next.story, next.media)
      const steps = history.current
      if (!restore) {
        if (!editing || editing !== steps.editing) {
          steps.undo.push({ project: before, time: cursor, selection })
          if (steps.undo.length > 25) steps.undo.shift()
        }
        steps.redo = []
      }
      steps.editing = editing
      const changed = { ...checked, revision: crypto.randomUUID() }
      draft.current = changed
      setSaved(false)
      setProject(changed)
      setError('')
      setStatus('')
      setCursor(time)
      if (multi && (next.story.shots.length !== rows.length || next.story.shots.some((s, i) => s.id !== rows[i].shot.id))) setSelection([])
      // Only an explicit update commits the local editor draft to the GLX document.
      if (embedded) return
      void saveStoryDraft(workspaceId, before, changed).then(() => {
        if (draft.current === changed) { setSaved(true); setStorageError('') }
      }).catch(e => setStorageError(previous => previous || message(e)))
    } catch (e) {
      const reason = message(e)
      setError(reason)
      return reason
    }
  }
  function undo(redo: boolean) {
    const { undo, redo: future } = history.current
    const target = (redo ? future : undo).pop()
    if (!target) return
    const opposite = redo ? undo : future
    opposite.push({ project, time: cursor, selection })
    if (!commit(target.project, target.time, undefined, true)) setSelection(target.selection)
  }
  function setShots(shots: StoryShot[], to: number, ratio = story.ratio) {
    if (shots === story.shots && ratio === story.ratio) return
    const row = storyTimeline(shots)[Math.min(to, shots.length - 1)]
    return commit({ story: { ...story, shots, ratio }, media }, row?.start ?? 0)
  }
  function move(from: number, to: number) { setShots(moveShot(story.shots, from, to), to) }

  function seek(time: number) {
    setSelection([])
    setCursor(time)
  }
  function pick(index: number, range: boolean, toggle: boolean) {
    const item = rows[index]
    if (!range && !toggle) return seek(item.start)
    const ids = multi ? selection : [shot.id]
    if (range) {
      const anchor = story.shots.findIndex(s => s.id === ids[0])
      const span = story.shots.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)
      setSelection((index < anchor ? span.reverse() : span).map(s => s.id))
      setCursor(item.start)
    } else if (ids.includes(item.shot.id)) {
      const keep = ids.filter(id => id !== item.shot.id)
      setSelection(keep)
      if (shot === item.shot && keep.length) setCursor(rows.find(row => row.shot.id === keep[0])!.start)
    } else {
      setSelection([...ids, item.shot.id])
      setCursor(item.start)
    }
  }
  function duplicate() {
    if (!chosen.length || chosen.length + rows.length > maxShots) return
    const copies = chosen.map(s => ({ ...s, id: crypto.randomUUID() }))
    const at = story.shots.indexOf(chosen.at(-1)!) + 1
    const next = [...story.shots]
    next.splice(at, 0, ...copies)
    if (!setShots(next, at)) setSelection(copies.map(s => s.id))
  }
  function remove() {
    if (!chosen.length) return
    setShots(story.shots.filter(s => !chosen.includes(s)), story.shots.indexOf(chosen[0]))
    editor.current?.focus({ preventScroll: true })
  }

  async function run(label: Job, action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current || !ready || confirm || pendingVtt || pendingList) return
    const controller = new AbortController()
    operation.current = controller
    setJob(label)
    setError('')
    setStatus('')
    try { await action(controller.signal) }
    catch (e) { if (!controller.signal.aborted) setError(message(e)) }
    finally { operation.current = null; setJob('') }
  }
  function play(record: boolean) {
    void run(record ? '正在合成' : '正在预览', async signal => {
      const from = record || cursor >= total - .03 ? 0 : cursor
      seek(from)
      const bytes = await playStory(canvas.current!, project, from, record, setCursor, signal)
      signal.throwIfAborted()
      setCursor(total)
      if (bytes && await saveFile(story, 'webm', bytes)) setStatus('视频已导出')
    })
  }
  function importFiles(input: File[] | 'design') {
    if (!input.length) return
    if (input !== 'design' && input.some(f => /\.csv$/i.test(f.name))) return importEditList(input)
    void run('正在导入', async signal => {
      let files: File[]
      if (input === 'design') {
        const { desk } = await loadDesign(workspaceId)
        const selected = desk.boards.find(board => board.id === desk.active)
        if (!selected || !selected.layers.some(layer => !layer.hidden)) throw new Error('当前设计没有可见图层。')
        files = [await designPng(selected, undefined, signal)]
      } else files = input
      if (files.length + rows.length > maxShots) throw new Error('单个工程最多 150 个镜头。')
      if ([...media.values(), ...files].reduce((sum, file) => sum + file.size, 0) > maxSources) throw new Error('分镜素材总量不能超过 128 MB。')
      const sources = new Map(media), shots = [...story.shots], images: Record<string, string> = {}
      for (const file of files) {
        const { shot, poster } = await inspectShot(file, file.name, signal)
        sources.set(shot.asset, file)
        images[shot.asset] = poster
        shots.push(shot)
      }
      signal.throwIfAborted()
      setPosters(prev => ({ ...prev, ...images }))
      commit({ story: { ...story, shots }, media: sources }, total)
    })
  }
  function applySubtitles(result: ReturnType<typeof importVtt>, replace: boolean) {
    setPendingVtt(undefined)
    if (!commit({ story: result.apply(replace), media }, cursor)) setStatus('已导入字幕')
  }
  function importSubtitles(file: File) {
    void run('正在导入', async signal => {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer())
      signal.throwIfAborted()
      const result = importVtt(story, { name: file.name, text })
      if (result.existing || result.warnings) setPendingVtt(result)
      else applySubtitles(result, false)
    })
  }
  function exportSubtitles(original?: { name: string; text: string }) {
    void run('正在导出字幕', async () => {
      const bytes = new TextEncoder().encode(original?.text ?? writeVtt(story))
      if (await saveFile(story, 'vtt', bytes, original?.name)) setStatus('字幕已导出')
    })
  }
  function exportEditList() {
    void run('正在导出剪辑表', async () => {
      if (await saveFile(story, 'csv', new TextEncoder().encode(writeEditList(story.shots)))) {
        exportedShots.current = story.shots
        setStatus('剪辑表已导出')
      }
    })
  }
  function applyEditList(list: EditList, keepLocal = false) {
    setPendingList(undefined)
    const shots = keepLocal ? list.retained : list.shots
    const changed = shots.length !== story.shots.length || shots.some((s, i) => s !== story.shots[i])
    if (changed) {
      if (commit({ story: { ...story, shots }, media: list.sources }, 0)) return
      setPosters(prev => ({ ...prev, ...list.images }))
    }
    setStatus(changed ? '剪辑表已导入' : '镜头未变')
    if (list.issues.length) setError(list.issues.join(' '))
  }
  function importEditList(files: File[]) {
    void run('正在导入', async signal => {
      const tables = files.filter(f => /\.csv$/i.test(f.name))
      if (tables.length !== 1) throw new Error('请选择一份 CSV 剪辑表，可同时选择表中引用的素材。')
      const input = readEditList(new TextDecoder('utf-8', { fatal: true }).decode(await tables[0].arrayBuffer()))
      const sources = new Map(media), images: Record<string, string> = {}, loaded: StoryShot[] = []
      for (const file of files) {
        if (file === tables[0] || !input.cuts.some(c => c.name === file.name) || story.shots.some(s => s.name === file.name)) continue
        try {
          const { shot, poster } = await inspectShot(file, file.name, signal)
          loaded.push(shot)
          sources.set(shot.asset, file)
          images[shot.asset] = poster
        } catch (e) { signal.throwIfAborted(); input.issues.push(file.name + ' ' + message(e)) }
      }
      signal.throwIfAborted()
      const list = { ...arrangeEditList(input, story.shots, loaded, exportedShots.current), sources, images }
      if (list.conflicts.length) setPendingList(list)
      else applyEditList(list)
    })
  }
  function importProject(file: File) {
    void run('正在导入', async signal => {
      if (file.size > maxSources + 1024 * 1024) throw new Error('分镜工程文件过大。')
      const next = openStoryArchive(new Uint8Array(await file.arrayBuffer()))
      const images: Record<string, string> = {}
      for (const [id, blob] of next.media) {
        const { shot, poster } = await inspectShot(blob, id, signal)
        if (next.story.shots.some(s => s.asset === id && s.duration !== null && (shot.duration === null || s.end > shot.duration + .05)))
          throw new Error('视频时长和工程记录不一致。')
        images[id] = poster
      }
      signal.throwIfAborted()
      setPosters(prev => ({ ...prev, ...images }))
      if (rows.length) setConfirm(next)
      else commit(next, 0)
    })
  }
  const splitAt = round(previewAt)
  function patchShot(patch: Partial<StoryShot>, typing = false) {
    const next = [...story.shots]
    next[position] = { ...shot, ...patch }
    if (next[position].start !== shot.start || next[position].end !== shot.end || next[position].rate !== shot.rate) return setShots(next, position)
    return commit({ story: { ...story, shots: next }, media }, cursor, typing ? 'caption-' + shot.id : undefined)
  }
  const target = {
    scope: 'storyboard:' + workspaceId, label: multi ? '所选镜头' : '当前镜头',
    items: chosen.map((item, index) => {
      const number = story.shots.indexOf(item) + 1
      const context = { number, file: item.name, startOnTimeline: round(rows[number - 1].start), cues: item.cues }
      if (multi) return { ...timelineItem(item, index), label: `镜头 ${number} · ${item.name}`, context }
      const values = { caption: item.caption, fit: item.fit, end: item.end }
      return { id: item.id, label: (item.duration !== null ? '视频镜头 ' : '静帧镜头 ') + number, context,
        values: item.duration !== null ? { ...values, start: item.start, rate: item.rate ?? 1, volume: item.volume ?? 1, muted: item.muted } : values }
    }),
  }
  const inspector = shot ? <fieldset disabled={busy} hidden={!inspectorHost && !localPanel} className="story-inspector-host">
    <ShotPanel key={shot.id} shot={shot} index={position} count={rows.length} splitAt={splitAt} crowded={crowded}
      onPatch={patchShot}
      onMove={to => move(position, to)}
      onSplit={() => {
        const next = [...story.shots]
        const right = shot.duration === null ? { end: round(shot.end - splitAt) } : { start: splitAt }
        const cues = splitCaptions(shot, splitAt)
        next.splice(position, 1, { ...shot, end: splitAt, cues: cues.left },
          { ...shot, id: crypto.randomUUID(), ...right, cues: cues.right })
        setShots(next, position + 1)
      }}/>
    {!!story.vttSources?.length && <details className="story-vtt-sources">
      <summary>取出原始字幕（{story.vttSources.length}）</summary>
      {story.vttSources.map((file, i) => <button key={i} type="button" onClick={() => exportSubtitles(file)}>{file.name}</button>)}
    </details>}
  </fieldset> : null
  const progress = job === '正在合成' ? '正在合成，请保持窗口可见' : job || status ||
    (embedded ? saved ? '工程原件' : '未更新本稿' :
      storageError ? '本机未保存' : saved ? '已保存在本机' : ready ? '保存中…' : loadFailed ? '未打开' : '正在读取')
  const shotCount = ' · ' + rows.length + ' 个镜头'
  return <section className="storyboard" aria-label="视频分镜" ref={editor} tabIndex={-1} onBlur={() => { history.current.editing = undefined }}
    onKeyDown={e => {
      if (busy || clipOpen || e.defaultPrevented || e.nativeEvent.isComposing || (e.target as Element).closest('input, textarea, [contenteditable], dialog.studio-object-ai')) return
      const key = e.key.toLowerCase(), command = e.ctrlKey || e.metaKey
      // A closed property selector has no text history. Native undo can revert the previous caption.
      if (e.target instanceof HTMLSelectElement && (!command || (key !== 'z' && key !== 'y') || e.target.matches(':open'))) return
      if (command && key === 'z') undo(e.shiftKey)
      else if (command && key === 'y') undo(true)
      else if (command && key === 'd' && shot) duplicate()
      else if (command && key === 'a' && shot) setSelection(story.shots.map(s => s.id))
      else if (key === 'escape' && multi) setSelection([])
      else if ((key === 'delete' || key === 'backspace') && shot) { if (!e.repeat) remove() }
      else return
      e.preventDefault()
      e.stopPropagation()
    }}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
    onDrop={e => {
      if (e.dataTransfer.files.length) { e.preventDefault(); if (!busy) importFiles(Array.from(e.dataTransfer.files)) }
    }}>
    {embedded && <div className="studio-row embedded-story-actions">
      <strong>工程内分镜</strong>
      <button type="button" disabled={!!job} onClick={embedded.close}>{saved ? '关闭分镜' : '放弃本次修改'}</button>
      <button type="button" className="studio-run" disabled={busy || saved || !rows.length}
        onClick={() => void run('正在打包', () => embedded.update(draft.current))}>更新本稿</button>
    </div>}
    <input ref={add} hidden multiple aria-label="添加本机素材" type="file" accept={storyboardTypes.join(',')}
      onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = '' }}/>
    <input ref={subtitles} hidden aria-label="选择 WebVTT 字幕" type="file" accept=".vtt,text/vtt"
      onChange={e => { const file = e.target.files?.[0]; if (file) importSubtitles(file); e.target.value = '' }}/>
    <input ref={editList} hidden multiple aria-label="选择剪辑表和素材" type="file" accept={['.csv', ...storyboardTypes].join(',')}
      onChange={e => { if (e.target.files?.length) importEditList(Array.from(e.target.files)); e.target.value = '' }}/>
    <input ref={open} hidden aria-label="选择分镜工程" type="file" accept=".zip"
      onChange={e => { const file = e.target.files?.[0]; if (file) importProject(file); e.target.value = '' }}/>
    <StudioToolbar className="story-toolbar" groups={[
      { id: 'title', content: <>
        <input aria-label="分镜标题" className="story-title" disabled={busy} value={story.title} maxLength={125} placeholder="未命名分镜"
          onChange={e => commit({ story: { ...story, title: e.target.value }, media }, cursor, 'title')}/>
        <span className="story-status" role="status" title={progress + shotCount}>{progress}<span>{shotCount}</span></span>
      </> },
      { id: 'history', content: <>
        <button type="button" title="撤销分镜编辑" aria-label="撤销分镜编辑" onClick={() => undo(false)} disabled={busy || !history.current.undo.length}><Undo2 size={16}/></button>
        <button type="button" title="重做分镜编辑" aria-label="重做分镜编辑" onClick={() => undo(true)} disabled={busy || !history.current.redo.length}><Redo2 size={16}/></button>
      </> },
      { id: 'media', priority: 6, content: <button type="button" disabled={busy} onClick={() => add.current?.click()}><ImagePlus size={16}/>添加素材</button> },
      ...(workspaceId ? [{ id: 'design', priority: 3, content: <button type="button" disabled={busy} onClick={() => importFiles('design')}
        title="将该工作区当前设计的已保存画面作为新镜头，后续修改互不影响">加入当前设计</button> }] : []),
      { id: 'ratio', priority: 2, content: <select aria-label="画幅" title={'画幅 · ' + width + ' × ' + height}
        disabled={busy} value={story.ratio} onChange={e => commit({ story: { ...story, ratio: e.target.value as Story['ratio'] }, media }, cursor)}>
        {Object.keys(frameSizes).map(key => <option key={key}>{key}</option>)}
      </select> },
      ...(shot ? [{ id: 'zoom', priority: 4, right: true, content: <StudioZoom view={view}/> }] : []),
      { id: 'subtitles', priority: 1, content: <>
        <button type="button" disabled={busy || !rows.length} title="按整条分镜时间导入 WebVTT 字幕" onClick={() => subtitles.current?.click()}>导入字幕</button>
        <button type="button" disabled={busy || !rows.length} title="导出当前编排的 WebVTT 字幕" onClick={() => exportSubtitles()}>导出字幕</button>
      </> },
      { id: 'project', priority: 1, right: true, content: <>
        <button type="button" disabled={busy} onClick={() => open.current?.click()}><FileArchive size={15}/>打开工程</button>
        <button type="button" disabled={busy || !rows.length} onClick={() => void run('正在打包', async signal => {
          const bytes = await archiveStory(project)
          signal.throwIfAborted()
          if (await saveFile(story, 'zip', bytes)) setStatus('工程与素材已打包')
        })}><Download size={15}/>导出工程</button>
      </> },
      ...(inspectorHost || shot ? [{ id: 'inspector', right: true, content:
        <button type="button" className="studio-inspector-toggle" aria-pressed={panel} aria-label="镜头设置" title="显示或收起镜头设置"
          onClick={() => inspectorHost ? surface?.toggleInspector?.() : setLocalPanel(!localPanel)}><SlidersHorizontal size={15}/><span>镜头设置</span></button> }] : []),
    ]} more={<>
      {!embedded && workspaceId && <button type="button" disabled={busy} onClick={() => setClipOpen(true)}>单片段裁剪</button>}
      <button type="button" disabled={busy} onClick={() => editList.current?.click()}
        title="按 CSV 行序导入文件、入点和出点，可同时选择本机素材">导入剪辑表</button>
      <button type="button" disabled={busy || !rows.length} onClick={exportEditList}
        title="导出 CSV，可按整行排序后带回本稿。素材和分时字幕保留在工程内">导出剪辑表</button>
    </>} primary={<button type="button" className="studio-run" aria-label="导出 WebM" disabled={busy || !rows.length || !webmSupported()}
      onClick={() => play(true)} title={webmSupported() ? '本机实时合成，合成期间请保持窗口可见' : '当前环境不支持 WebM 录制'}>
      <Film size={16}/><span>导出 WebM</span>
    </button>}/>
    {clipOpen !== undefined && <StudioClip workspaceId={workspaceId} open={clipOpen} onInsert={onInsert} onInsertMedia={onInsertMedia}
      reopen={busy ? undefined : () => setClipOpen(true)} close={() => setClipOpen(false)} />}
    {storageError && <DismissibleError className="story-alert" message={storageError}><span>分镜尚未保存</span></DismissibleError>}
    {error && <DismissibleError className="story-alert" message={error} onDismiss={() => setError('')}/>}
    {pendingList && <div className="story-confirm" role="status">
      剪辑表与当前稿的设置不同，请选择如何处理{pendingList.conflicts.join('、')}。
      <button type="button" onClick={() => setPendingList(undefined)}>取消</button>
      <button type="button" onClick={() => applyEditList(pendingList, true)}>保留当前设置</button>
      <button type="button" onClick={() => applyEditList(pendingList)}>采用表中设置</button>
    </div>}
    {pendingVtt && <div className="story-confirm" role="status">
      「{pendingVtt.name}」按整条分镜时间导入。{pendingVtt.warnings && pendingVtt.warnings + '，原文件将随工程保留。'}
      {pendingVtt.existing && '替换将移除现有整镜和分时字幕。'}
      <button type="button" onClick={() => setPendingVtt(undefined)}>取消</button>
      {pendingVtt.existing && <button type="button" onClick={() => applySubtitles(pendingVtt, true)}>替换全部字幕</button>}
      <button type="button" className="studio-run" onClick={() => applySubtitles(pendingVtt, false)}>
        {pendingVtt.existing ? '合并字幕' : '按纯文字导入'}</button>
    </div>}
    {confirm && <div className="story-confirm">打开「{confirm.story.title || '未命名分镜'}」将替换当前分镜，包括 {rows.length} 个镜头。
      <button type="button" onClick={() => setConfirm(undefined)}>取消</button>
      <button type="button" className="studio-run" onClick={() => { commit(confirm, 0); setConfirm(undefined) }}>确认打开</button>
    </div>}
    <div className="story-work">
      {shot
        ? <div className="story-preview" {...view.surface} title="拖动平移 · 滚轮缩放 · 按 0 居中">
            <canvas width={width} height={height} ref={canvas} style={view.style} aria-label="分镜合成预览"/>
          </div>
        : loadFailed && !ready ? <div className="story-preview"><button type="button" onClick={() => {
          setError(''); setLoadFailed(false); setLoadAttempt(n => n + 1)
        }}>重新打开分镜</button></div> : <div className="story-preview">
          <div className="story-empty">
            <Clapperboard size={40} strokeWidth={1.5}/>
            <strong>{ready ? '拖入图片或视频，编排第一组镜头' : '正在读取本机分镜'}</strong>
            <span>支持 JPG、PNG、WebP、MP4、WebM 和 OGG，合计最多 128 MB</span>
            <div className="story-empty-actions">
              <button className="studio-run" type="button" disabled={busy} onClick={() => add.current?.click()}>选择本机文件</button>
              {!embedded && workspaceId && <button type="button" disabled={busy} onClick={() => setClipOpen(true)}>
                <Scissors size={15}/>裁剪单个音视频
              </button>}
            </div>
          </div>
        </div>}
      {inspectorHost ? createPortal(inspector ?? <p className="story-inspector-empty">添加素材后，可在这里设置镜头时长、画面和字幕。</p>, inspectorHost) : inspector}
    </div>
    {rows.length > 0 && <div className="story-timeline">
      <div className="story-transport">
      <div className="story-controls">
        <button type="button" aria-label="回到片头" disabled={busy} onClick={() => seek(0)}><RotateCcw size={14}/></button>
        {playing ? <button type="button" onClick={() => operation.current?.abort()}>
          {job === '正在合成' ? <><Square size={14}/>取消合成</> : <><Pause size={14}/>暂停</>}
        </button> : <button type="button" disabled={busy} onClick={() => play(false)}><Play size={14}/>播放</button>}
        <time>{storyTime(cursor)}</time>
        <input type="range" aria-label="播放位置" min={0} max={total} step=".01" value={cursor} disabled={busy}
          onChange={e => seek(Number(e.currentTarget.value))}/>
        <time>{storyTime(total)}</time>
        <span className="story-full">整条</span>
        {workspaceId && <StudioObjectAi tool="storyboard" {...storyboardProposal(story, 'timeline:' + workspaceId)} label="整条分镜" buttonLabel="AI 编排分镜"
          evidence={() => storyboardEvidence(project, story.shots, shot, cursor, audioShot === shot)}
          timeline={!embedded && !clipOpen ? boardReference : undefined}
          selectionReference={false} disabled={busy} request={instruction => boardRequest(story, instruction)}
          summary={changes => timelineSummary(story.shots, changes)}
          apply={changes => {
            const next = applyStoryboard(story, changes)
            const reason = setShots(next.shots, next.shots.findIndex(item => item.id === shot.id), next.ratio)
            if (reason) throw new Error(reason)
          }}/>}
        {onInsert && <button type="button" className="story-to-draft" title="将整条分镜的时间、文件名与字幕加入对话" aria-label="分镜写入草稿"
          disabled={busy} onClick={() => { try { onInsert(timelineSnapshot(boardReference)) } catch (e) { setError(message(e)) } }}>
          <MessageSquarePlus size={15}/><span>分镜写入草稿</span>
        </button>}
      </div>
      <div className="story-selection" role="toolbar" aria-label="镜头操作">
        <span title="按 Ctrl 点选多个镜头，按 Shift 连选，按 Esc 回到当前镜头">{multi ? `已选 ${chosen.length} 个镜头` : `镜头 ${position + 1}`}</span>
        {workspaceId && <StudioObjectAi tool="storyboard" {...target} buttonLabel="AI 修改" disabled={busy || clipOpen}
          evidence={() => storyboardEvidence(project, chosen, shot, cursor, audioShot === shot)}
          hint={multi ? '只编辑所选镜头。item 的编号对应选区内顺序，未选中的位置不变。' + timelineHint
            : 'caption 为字幕，最多 300 字。fit 用 contain 完整显示或 cover 裁切铺满。指定片长可用 intent.seconds，软件根据入点计算出点。' +
              (shot.duration !== null ? `start 和 end 为原片入点和出点（秒），范围 0 至 ${shot.duration}，rate 为播放倍速（${minRate} 至 ${maxRate}），intent.seconds 为变速后的播放秒数，至少 ${minSeconds} 秒。volume 为音量（0 至 1），muted 表示静音。`
                : `end 为静帧停留时长（秒），范围 ${minSeconds} 至 3600。`)}
          resolve={(changes, intent) => multi ? resolveTimeline(chosen, changes, intent) : resolveClip(shot, changes, intent)}
          summary={multi ? changes => '选区' + timelineSummary(chosen, changes) : undefined}
          apply={changes => {
            if (!multi) {
              const reason = patchShot(changes[0].patch)
              if (reason) throw new Error(reason)
              return
            }
            const replacements = applyTimeline(chosen, changes)
            let slot = 0
            const next = story.shots.map(item => chosen.includes(item) ? replacements[slot++] : item)
            const reason = setShots(next, next.findIndex(item => item.id === shot.id))
            if (reason) throw new Error(reason)
            setSelection(selection)
          }}/>}
        {workspaceId && shot.duration !== null && <label title="AI 编排和修改会参考选段画面与字幕。勾选后附当前镜头的原声，最多 60 秒。">
          <input type="checkbox" checked={audioShot === shot} disabled={busy}
            onChange={event => setAudioShot(event.currentTarget.checked ? shot : undefined)} />AI 附本镜原音
        </label>}
        {onInsert && <button type="button" aria-label="加入对话" title="加入对话 · 只引用所选镜头的文件名、时间、字幕和画面设置" disabled={busy}
          onClick={() => { try { onInsert(studioSelectionSnapshot(target)) } catch (e) { setError(message(e)) } }}>
          <MessageSquarePlus size={14}/><span>加入对话</span>
        </button>}
        <button type="button" title={chosen.length + rows.length > maxShots ? '每条分镜最多 150 个镜头' : '复制所选镜头（Ctrl+D）'}
          disabled={busy || chosen.length + rows.length > maxShots} onClick={duplicate}><Copy size={14}/>复制</button>
        <button type="button" title="从分镜移除所选镜头，保留原文件（Delete）" disabled={busy} onClick={remove}><Trash2 size={14}/>移除</button>
      </div>
      </div>
      <div className="story-clips" ref={timeline} role="list" aria-label="镜头序列">
        {rows.map(({ shot: item, start, end }, i) =>
          <div role="listitem" key={item.id} style={{ width: Math.min(340, 92 + (end - start) * 17) }}>
            <button type="button" className="story-shot" aria-pressed={chosen.includes(item)} aria-current={i === position}
              title={item.name + ' · Ctrl 多选，Shift 连选，拖动调整顺序'}
              onClick={e => pick(i, e.shiftKey, e.ctrlKey || e.metaKey)} disabled={busy} draggable={!busy}
              onDragStart={e => { dragging.current = i; e.dataTransfer.effectAllowed = 'move' }}
              onDragEnd={() => { dragging.current = null }}
              onDragOver={e => { if (dragging.current !== null) e.preventDefault() }}
              onDrop={e => {
                if (dragging.current === null) return
                e.preventDefault()
                move(dragging.current, i)
                dragging.current = null
              }}>
              {posters[item.asset] && <img src={posters[item.asset]} draggable={false} alt=""/>}
              <span>{i + 1} · {storyTime(end - start)}</span>
              <strong>{item.caption.trim() || item.cues?.[0]?.text || item.name}</strong>
              {i === position && <i style={{ left: ((cursor - start) / (end - start) * 100) + '%' }}/>}
            </button>
            <button type="button" className="story-pick" role="checkbox" aria-checked={chosen.includes(item)} aria-label={`多选镜头 ${i + 1}`}
              disabled={busy || !multi && i === position} title="点选多个镜头，按 Shift 连选" onClick={e => pick(i, e.shiftKey, true)}>
              {chosen.includes(item) && <Check size={13} strokeWidth={3}/>}
            </button>
          </div>)}
      </div>
    </div>}
  </section>
}
