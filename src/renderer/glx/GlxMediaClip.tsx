import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, AudioLines, Copy, Pause, Play, Redo2, Scissors, Trash2, Undo2 } from 'lucide-react'
import type { ProjectData } from '../../core/v2/guolingProject'
import { glxMaterialUses } from '../../core/v2/glxMaterialIndex'
import type { ProjectEditInput } from '../../core/v2/projectEdit'
import { fileResourceMime } from '../../shared/document/fileResourceMime'
import type { GlxDocumentScope } from '../../shared/workbench/glxDesktop'
import { ClipRange } from '../workbench/studio/StudioClip'
import { ClipActions, useClipHistory } from '../workbench/studio/ClipActions'
import { DismissibleError } from '../ui/DismissibleError'
import { cueText, readVtt } from '../workbench/studio/storyboardCaptions'
import { clipContext } from '../workbench/studio/clipContext'
import { clipEvidence } from '../workbench/studio/clipEvidence'
import { MediaAssistant } from '../editing/media/MediaAssistant'
import type { MediaEditContext } from '../editing/media/MediaEditContext'
import { VideoAudioTools } from '../editing/media/VideoAudioTools'
import { videoAudioContext } from '../../shared/html/videoAudio'
import { videoRows, editSegments, minClip, type VideoSegmentEdit } from '../documentFiles/html/HtmlVideoEdits'
import { glxClipSource } from './glxClipSource'
import { checkTimeline, clipInstructions, clipTimeline, editGlxClip, timelinePatch, videoInstructions, type ClipDraft as Draft } from './glxClipEdit'
import { GlxClipPreview } from './GlxClipPreview'
import { copyPath } from './glxCopyPath'
import { Volume } from './GlxMediaEditor'
import { glxVideoTimeline } from './GlxMediaShelf'
import { useGlxSharedEdit } from './GlxSharedEdit'
import { useGlxAiFocus } from './useGlxAiFocus'
import './glxMediaClip.css'

type Block = ProjectData['canvas']['blocks'][number]
type Change = { path: string; before?: string; after: string }
type Operations = ProjectEditInput['operations']
type Props = {
  scope: GlxDocumentScope; project: ProjectData; blockId: string; pageId: string; active: boolean
  onWrite(changes: Change[], baseRevision: number, operations?: Operations): Promise<void>
  onReplace?(): Promise<void>
  onDirtyChange(value: boolean): void; onClose(): void; onSave(): Promise<boolean>
  canUndo: boolean; canRedo: boolean; onUndo(): Promise<void>; onRedo(): Promise<void>
}
type Meter = { duration: number; currentTime: number; playing: boolean; failed: boolean }
const explain = (error: unknown) => error instanceof Error ? error.message : String(error)
const round = (n: number) => Math.round(n * 1000) / 1000
const clock = (n: number) => {
  const time = round(Math.abs(n))
  return (n < 0 ? '−' : '') + Math.floor(time / 60) + ':' + (time % 60).toFixed(3).padStart(6, '0')
}
const initial = (block: Block, revision: number): Draft => ({
  revision, start: block.clip?.start ?? 0, end: block.clip?.end, rate: block.media?.playbackRate ?? 1,
  volume: block.media?.volume ?? 1, muted: block.media?.muted ?? false, captions: block.captions, offset: 0, edits: {},
  controls: block.media?.controls ?? true, loop: block.media?.loop ?? false, autoplay: block.media?.autoplay ?? false,
  fit: block.media?.fit ?? 'contain', poster: block.media?.poster, timeline: glxVideoTimeline(block),
})

function parseTrack(text: string | Uint8Array | undefined) {
  if (text === undefined) return {}
  try {
    if (typeof text !== 'string') throw new Error('此字幕无法按 UTF-8 读取，仍保留原件。')
    return { track: readVtt(text) }
  } catch (error) { return { issue: explain(error) } }
}

/** Only the text file can fork. A clip is always a placement on the original clock. */
function updates(block: Block, edit: Draft, captions?: string) {
  const operations: Operations = [], previous = initial(block, edit.revision)
  if (previous.start !== edit.start || previous.end !== edit.end)
    operations.push({ op: 'block.trim', blockId: block.id, clip: { start: edit.start, end: edit.end } })
  const settings = {
    ...(previous.volume !== edit.volume && { volume: edit.volume }),
    ...(previous.rate !== edit.rate && { playbackRate: edit.rate }),
    ...(previous.muted !== edit.muted && { muted: edit.muted }),
    ...(previous.poster !== edit.poster && { poster: edit.poster }),
    ...(previous.controls !== edit.controls && { controls: edit.controls }),
    ...(previous.loop !== edit.loop && { loop: edit.loop }),
    ...(previous.autoplay !== edit.autoplay && { autoplay: edit.autoplay }),
    ...(previous.fit !== edit.fit && { fit: edit.fit }),
    ...(previous.timeline !== edit.timeline && { timeline: edit.timeline }),
  }
  const patch = {
    ...(Object.keys(settings).length && { media: { ...block.media, ...settings } }),
    ...(captions !== block.captions && { captions: captions ?? null }),
  }
  if (Object.keys(patch).length) operations.push({ op: 'block.update', blockId: block.id, patch })
  return operations
}

export const GlxMediaClip = forwardRef<{ flush(): Promise<boolean> }, Props>(function GlxMediaClip(props, ref) {
  const block = props.project.canvas.blocks.find(b => b.id === props.blockId)
  return block ? <ClipEditor {...props} block={block} ref={ref} />
    : <p role="status">当前音视频已移除。<button onClick={props.onClose}>返回画布</button></p>
})

const ClipEditor = forwardRef<{ flush(): Promise<boolean> }, Props & { block: Block }>(function ClipEditor(props, ref) {
  const { scope, block, project, pageId, active } = props
  const steps = useClipHistory<Draft>()
  const { draft } = steps
  const edit = draft ?? initial(block, scope.baseRevision)
  const { offset, edits, captions } = edit
  const [source, setSource] = useState<{ url: string; path: string; resume?: number }>()
  const playhead = useRef<number | undefined>(undefined)
  const [meter, setMeter] = useState<Meter>()
  const [selected, setSelected] = useState<number>()
  const [segment, setSegment] = useState(0)
  const [showAssistant, setShowAssistant] = useState(true)
  const [includeAudio, setIncludeAudio] = useState(false)
  const [preview, setPreview] = useState<{ url: string; vtt?: string; timeline: ReturnType<typeof clipTimeline> }>()
  const [writing, setWriting] = useState(false), [error, setError] = useState('')
  const composing = useRef(false), pending = useRef<Promise<boolean> | undefined>(undefined)
  const player = useRef<HTMLIFrameElement>(null), root = useRef<HTMLElement>(null)
  const audio = fileResourceMime(block.path).startsWith('audio/')
  const duration = meter && Number.isFinite(meter.duration) ? meter.duration : undefined
  const timeline = clipTimeline(edit, duration ?? 0)
  const rows = videoRows(timeline)
  const current = Math.min(segment, rows.length - 1)
  const { start, end, rate, volume, muted } = edit.timeline?.segments[current] ?? edit
  const total = rows.at(-1)!.end
  const now = meter?.currentTime ?? 0
  const stop = end ?? duration
  const elapsed = Math.max(0, Math.min(now, stop ?? now) - start) / rate
  const at = rows[current].start + elapsed
  const moved = draft && draft.revision !== scope.baseRevision
  const blocked = !!(moved || writing || block.locked)
  const sourceFile = useMemo(() => {
    let cached: ReturnType<typeof glxClipSource> | undefined
    return {
      open: () => cached ??= glxClipSource(scope, project, block.path).catch(error => { cached = undefined; throw error }),
      close: () => { void cached?.then(f => f.release(), () => {}) },
    }
  }, [scope.documentId, scope.epoch, scope.baseRevision, block.path])
  useEffect(() => () => sourceFile.close(), [sourceFile])
  useEffect(() => {
    setPreview(undefined)
    setSelected(undefined)
    setSegment(0)
    setMeter(undefined)
    playhead.current = undefined
  }, [block.path])
  const beyond = !!duration && timeline.segments.some(s => !s.source && (s.start >= duration || s.end > duration))
  const before = captions ? project.files[captions] : undefined
  // A concurrent change may remove or reorder cues. Keep the author's exact
  // source and cue indices together until this draft is applied or discarded.
  const text = edit.imported ?? edit.captionBase ?? before
  const { track, issue } = useMemo(() => parseTrack(text), [text])
  const usage = useMemo(() => captions ? glxMaterialUses(project).get(captions) ?? [] : [], [project, captions])
  const count = new Set(usage.filter(u => !u.referencedBy).map(u => u.blockId ?? u.owner ?? u.label).concat(block.id)).size
  const shared = useGlxSharedEdit(captions ?? '', count, block.id)
  const changedText = track && (offset !== 0 || Object.keys(edits).some(i => edits[+i] !== track.parts[+i].raw))
  const activeText = (i: number) => edits[i] === undefined ? track!.cues[i].text : cueText(edits[i])
  const focusCue = selected !== undefined && track?.cues[selected] ? selected : undefined
  const cue = focusCue === undefined ? undefined : track!.cues[focusCue]
  const summaryStart = cue ? cue.start + offset : start, summaryEnd = cue ? cue.end + offset : stop
  const first = focusCue ?? track?.cues.findIndex(c => c.end + offset > start) ?? 0
  const index = first < 0 ? (track?.cues.length ?? 1) - 1 : first
  const nearby = track?.cues.slice(Math.max(0, index - 1), index + 2).map((c, i) =>
    clock(c.start + offset) + ' ' + activeText(Math.max(0, index - 1) + i).slice(0, 80))
  const label = ['原片 ' + clock(summaryStart) + '–' + (summaryEnd == null ? '结尾' : clock(summaryEnd)),
    cue && '片段 ' + clock(start) + '–' + (stop == null ? '结尾' : clock(stop)),
    rate + ' 倍速', captions, ...(nearby ?? []), '此引用仅含时间和文本'].filter(Boolean).join(' · ')
  const reference = useGlxAiFocus(active && !moved ? { kind: 'media', sourcePath: block.path,
    range: label, blockId: block.id, pageId, draft: !!draft } : undefined)

  const send = (data: object) => player.current?.contentWindow?.postMessage({ type: 'glx.media.audition', ...data }, '*')
  const settings = { clip: { start, end }, settings: { muted, volume, playbackRate: rate } }
  const seek = (time: number) => { setPreview(undefined); playhead.current = time; send({ playing: false, seek: time }) }
  const fail = (err: unknown) => setError(explain(err))
  useLayoutEffect(() => { root.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    let live = true
    // Request the original with no placement crop. A paused playhead can
    // inspect footage before or after the selection, even after a bad trim.
    void window.desktopAPI.glx!({ type: 'preview', ...scope, path: block.path, pageId, editing: true })
      .then(url => {
        if (!live) return
        // Read before changing iframe src. Its first metadata event may report 0.
        const resume = playhead.current
        setSource(previous => previous?.url === url ? previous
          : { url, path: block.path, resume: previous?.path === block.path ? resume : undefined })
      }, reason => { if (live) fail(reason) })
    return () => { live = false }
  }, [scope.documentId, scope.epoch, scope.baseRevision, pageId, block.path])
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (!player.current || event.source !== player.current.contentWindow) return
      if (event.data?.type === 'glx.media.metadata') {
        if (Number.isFinite(event.data.currentTime)) playhead.current = event.data.currentTime
        setMeter(event.data)
      }
      if (event.data?.type === 'glx.edit.mediaBlocked') setError('请再次点击播放。')
    }
    const pause = () => { if (!active || document.hidden) { setPreview(undefined); send({ playing: false }) } }
    pause()
    document.addEventListener('visibilitychange', pause)
    window.addEventListener('message', receive)
    return () => {
      document.removeEventListener('visibilitychange', pause)
      window.removeEventListener('message', receive)
    }
  }, [active])
  useEffect(() => { send(settings) }, [volume, muted, rate, start, end])

  function change(patch?: Partial<Draft>, field?: string) {
    setPreview(undefined)
    const next = patch && { ...edit, ...patch }
    if (next && next.captions !== edit.captions) setSelected(undefined)
    if (next && (!draft || next.captions !== edit.captions)) {
      const value = next.captions && project.files[next.captions]
      next.captionBase = typeof value === 'string' ? value : undefined
    }
    if (next) steps.record(next, field)
    else steps.reset()
    props.onDirtyChange(!!next)
    setError('')
  }
  // Keep incomplete numeric fields in the same draft until the author has
  // finished typing. Validation runs before playback, AI and project writes.
  function modifySegment(patch: Partial<Pick<Draft,'start'|'end'|'muted'|'volume'|'rate'>>, field?: string) {
    if (!edit.timeline) { change(patch, field); return }
    const segments = [...timeline.segments]
    const next = { ...segments[current], ...patch }
    segments[current] = { ...next, end: next.end ?? duration ?? 0 }
    change(timelinePatch({ ...timeline, segments }), field)
  }
  function removeCaption(i: number) {
    if (!track || blocked) return
    const next = track.removeCue(i, edits)
    change({ imported: next?.vtt, edits: next?.edits ?? {}, captions: next && captions, offset: next ? offset : 0 })
    setSelected(undefined)
  }
  function check() {
    checkTimeline(timeline, duration ?? 0)
  }
  function play(restart = false) {
    try {
      check()
      setPreview(undefined)
      send({ ...settings, playing: true, seek: restart || now < start || now >= stop! ? start : undefined })
      setError('')
    } catch (err) { fail(err) }
  }
  async function commit() {
    if (blocked || composing.current) return false
    if (!draft) return true
    setWriting(true)
    try {
      if (draft.timeline !== glxVideoTimeline(block) || draft.start !== (block.clip?.start ?? 0) || draft.end !== block.clip?.end) check()
      let target = captions, chosen: 'one' | 'all' | undefined
      const changes: Change[] = []
      if (captions && track && (changedText || edit.imported)) {
        const after = track.edit(edits, offset)
        if (before !== after) {
          chosen = await shared.choose()
          if (!chosen) return false
          if (chosen === 'one') target = copyPath(project, captions)
          changes.push({ path: target!, after, before: target === captions && typeof before === 'string' ? before : undefined })
        }
      }
      const operations = updates(block, draft, target)
      if (operations.length || changes.length) await props.onWrite(changes, draft.revision, operations)
      if (chosen) shared.confirm(chosen)
      change()
      return true
    } catch (err) { fail(err); return false }
    finally { setWriting(false) }
  }
  function flush() {
    return pending.current ??= commit().finally(() => { pending.current = undefined })
  }
  useImperativeHandle(ref, () => ({ flush }))
  function history(redo: boolean) {
    if (writing || moved) return
    setPreview(undefined)
    if (redo ? steps.canRedo : steps.canUndo) {
      props.onDirtyChange(!!steps.undo(redo))
      setError(''); setSelected(undefined)
      return
    }
    if (draft) return
    steps.reset()
    void (redo ? props.onRedo() : props.onUndo()).catch(fail)
  }
  async function loadTrack(file: File) {
    setWriting(true)
    try {
      const imported = await file.text()
      readVtt(imported)
      const path = 'files/' + file.name.replace(/\.vtt$/i, '') + '.vtt'
      change({ captions: Object.hasOwn(project.files, path) ? copyPath(project, path) : path, imported, edits: {}, offset: 0 })
    } catch (err) { fail(err) }
    finally { setWriting(false) }
  }
  const revision = useRef(0)
  const version = useMemo(() => String(++revision.current), [draft, scope.documentId, scope.epoch, scope.baseRevision,
    block.id, current, focusCue, duration, includeAudio, blocked, active])
  const latest = useRef(version)
  useLayoutEffect(() => {
    latest.current = version
    return () => { latest.current = '' }
  }, [version])
  function checkVersion() {
    if (version !== latest.current || blocked || !active || composing.current)
      throw new Error('当前稿或选区已变化，请重试。')
  }
  async function previewAll() {
    try {
      check()
      send({ playing: false })
      const { url } = await sourceFile.open()
      checkVersion()
      setPreview({ url, timeline, vtt: track?.edit(edits, offset) })
    } catch (reason) { fail(reason) }
  }
  function selectSegment(i: number, time: number) {
    setSegment(i)
    setSelected(undefined)
    seek(time)
  }
  function cut(action: VideoSegmentEdit) {
    try {
      check()
      const next = editSegments(timeline, action)
      if (next === timeline) throw new Error('请在片段内选择分割位置，两端至少保留 0.1 秒。')
      const i = action.type === 'move' ? action.to : action.type === 'split' || action.type === 'duplicate'
        ? current + 1 : Math.min(current, next.segments.length - 1)
      change(timelinePatch(next))
      selectSegment(i, next.segments[i].start)
    } catch (reason) { fail(reason) }
  }
  async function applyCommand(command: unknown) {
    checkVersion()
    if (!duration) throw new Error('请等待原片载入。')
    const path = 'files/' + block.path.split('/').at(-1)!.replace(/\.[^.]+$/, '') + '.vtt'
    const patch = await editGlxClip({ draft: edit, duration, index: current, isVideo: !audio, track,
      captionPath: Object.hasOwn(project.files, path) ? copyPath(project, path) : path,
      async cover(time) {
        const { source, mimeType } = await sourceFile.open()
        const result = await clipEvidence({ source, mimeType, start: 0, end: duration, currentTime: time, frames: 'current' })
        if (!result.frames.length) throw new Error(result.issues.join(' ') || '无法读取当前帧。')
        return result.frames[0].dataUrl
      },
    }, command)
    checkVersion()
    change(patch)
    if ('timeline' in patch) {
      const i = Math.min(current, (patch.timeline?.segments.length ?? 1) - 1)
      selectSegment(i, patch.timeline?.segments[i].start ?? patch.start ?? 0)
    }
    if (patch.imported) setSelected(undefined)
    return patch
  }
  async function addCaption() {
    if (!duration) return
    const position = Math.max(0, Math.min(round(now), duration - .1))
    const until = stop && position >= start && position + .001 < stop ? stop : duration
    try {
      const patch = await applyCommand({ addCaptions: [
        { start: position, end: Math.min(until, position + 2), text: '新字幕' },
      ] })
      const i = readVtt(patch.imported!).cues.findLastIndex(c => c.start === round(position))
      if (i < 0) return
      setSelected(i)
      requestAnimationFrame(() => {
        const field = root.current?.querySelectorAll<HTMLTextAreaElement>('.glx-clip-cues textarea')[i]
        field?.focus(); field?.select()
      })
    } catch (reason) { fail(reason) }
  }
  const context: MediaEditContext = {
    id: ['glx-clip', scope.documentId, scope.epoch, block.id].join(':'), version,
    label: (focusCue !== undefined ? '字幕 ' + (focusCue + 1) : '片段 ' + (current + 1)) + ' · ' +
      clock(summaryStart) + '–' + (summaryEnd == null ? '结尾' : clock(summaryEnd)),
    async capture() {
      checkVersion()
      check()
      const left = Math.max(0, summaryStart), right = Math.min(duration!, summaryEnd ?? duration!)
      if (!(right > left)) throw new Error('选段超出原片时长，请重新选择。')
      const material = {
        name: block.name ?? block.path.split('/').at(-1), duration, selectedSegment: current, selectedCaption: focusCue,
        playhead: now, segments: timeline.segments, controls: edit.controls, autoplay: edit.autoplay, loop: edit.loop,
        ...(!audio && { fit: edit.fit, hasPoster: !!edit.poster, audio: videoAudioContext(timeline.audio) }),
        offset, captions: track?.cues.flatMap((c, i) => c.start + offset < (stop ?? duration!) && c.end + offset > start || i === focusCue
          ? [{ index: i, start: c.start + offset, end: c.end + offset, text: edits[i] ?? track.parts[i].raw }] : []),
      }
      const evidence = await (async () => {
        if (audio && !includeAudio) return { instruction: '未附原声。' }
        try {
          const { source, mimeType } = await sourceFile.open()
          return await clipContext({ source, mimeType, start: left, end: right, currentTime: now, audio: includeAudio },
            audio ? undefined : rows[current], timeline.audio)
        } catch { return { instruction: '无法读取原片，仅依据已有文字和时间信息操作。' } }
      })()
      checkVersion()
      const instruction = [...clipInstructions, ...(!audio ? videoInstructions : []), JSON.stringify(material),
        '如附画面或声音，均来自原片，未叠加配音和倍速变化。选段内第 t 秒对应原片第 ' + left + ' + t 秒。',
        evidence.instruction].join('\n')
      return { ...evidence, instruction }
    },
    async apply(command) { await applyCommand(command) },
  }
  const here = Math.max(0, Math.min(100, (duration ? start / duration : 0) * 100))
  const there = Math.max(here, Math.min(100, (duration ? (stop ?? duration) / duration : 1) * 100))
  return <div className="glx-clip-workspace" data-assistant={showAssistant}>
  <section className="glx-clip" ref={root} tabIndex={-1} aria-label={audio ? '音频片段编辑' : '视频片段编辑'}
    onBlur={steps.endField}
    onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false }}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return
      const key = event.key.toLowerCase()
      if (event.ctrlKey || event.metaKey) {
        if (key === 's') { event.preventDefault(); event.stopPropagation(); void props.onSave() }
        if ((key === 'z' || key === 'y') && !(event.target as HTMLElement).closest('input,textarea')) {
          event.preventDefault(); event.stopPropagation(); history(key === 'y' || event.shiftKey)
        }
      } else if ((key === 'delete' || key === 'backspace') && focusCue !== undefined && !(event.target as HTMLElement).closest('input,textarea,select')) {
        event.preventDefault(); event.stopPropagation(); removeCaption(focusCue)
      } else if (key === ' ' && event.target === root.current) {
        event.preventDefault(); meter?.playing ? send({ playing: false }) : play()
      }
    }}>
    <header>
      <strong>{audio ? '音频' : '视频'}片段</strong>
      <button type="button" title="撤销" aria-label="撤销" disabled={!!moved || writing || !steps.canUndo && !props.canUndo} onClick={() => history(false)}><Undo2 size={15} /></button>
      <button type="button" title="重做" aria-label="重做" disabled={!!moved || writing || !steps.canRedo && (!!draft || !props.canRedo)} onClick={() => history(true)}><Redo2 size={15} /></button>
      <span role="status">{writing ? '正在更新工程…' : draft ? '尚未应用' : '使用原片 · 仅修改当前放置'}</span>
      <button type="button" aria-expanded={showAssistant} onClick={() => setShowAssistant(!showAssistant)}>果铃 AI</button>
      {props.onReplace && <button type="button" disabled={blocked || !active}
        title="先应用当前修改，再替换这处素材，保留原有交互和剪辑设置" onClick={() => {
          setPreview(undefined)
          send({ playing: false })
          void props.onReplace!().catch(fail)
        }}>{audio ? '替换音频' : '替换视频'}</button>}
      {draft && <button type="button" disabled={writing} onClick={() => change()}>放弃修改</button>}
      <button type="button" disabled={!draft || blocked} onClick={() => void flush()}>应用到工程</button>
      <button type="button" className="glx-primary" disabled={writing}
        onClick={async () => { if (await flush()) props.onClose() }}>完成</button>
    </header>
    <DismissibleError message={error} onDismiss={() => setError('')} />
    <DismissibleError message={moved ? '工程已更新，保留了本次输入。请核对后再修改。' : meter?.failed ? '无法播放此媒体，请检查文件格式。' : ''} />
    {beyond && <DismissibleError message="剪辑区间超出当前原片，请调整入点和出点。">
      <button type="button" disabled={blocked} onClick={() => {
        change(timelinePatch({ ...timeline, segments: [{ start: 0, end: duration!, volume, rate, muted }] }))
        selectSegment(0, 0)
      }}>恢复整段</button>
    </DismissibleError>}
    <ClipActions assistant scope={'glx-clip:' + scope.documentId + ':' + block.id + ':' + scope.baseRevision}
      name={block.name || block.path.split('/').at(-1)!} duration={duration}
      clip={{ start, end, volume, muted, rate, offset: track ? offset : undefined }} track={track} edits={edits}
      selected={focusCue} deselect={() => setSelected(undefined)} disabled={blocked || !active}
      onInsert={() => reference()} onError={fail}
      setCaption={(i, raw) => change({ edits: { ...edits, [i]: raw } })} removeCaption={removeCaption}
      apply={patch => {
        if (patch.offset !== undefined) track?.edit({}, patch.offset)
        change(patch)
      }}/>
    <div className="glx-clip-body">
      <div className="glx-clip-main">
        <div className="glx-clip-screen" data-audio={audio}>
          {source && <iframe ref={player} src={source.url} title="片段原片" sandbox="allow-scripts" allow="autoplay"
            onLoad={() => send({ ...settings, playing: false, seek: source.resume ?? start })} />}
          {audio && <div><AudioLines size={42} /><strong>{block.name ?? block.path.split('/').at(-1)}</strong>
            <time>{clock(now)}</time></div>}
          <output>{track?.cues.flatMap((c, i) => c.start + offset <= now && now < c.end + offset ? [activeText(i)] : []).join('\n')}</output>
          {preview && <GlxClipPreview {...preview} close={() => setPreview(undefined)} fail={fail} />}
        </div>
        <fieldset disabled={blocked} className="glx-clip-transport">
          <div className="glx-clip-bar">
            <button type="button" aria-label={meter?.playing ? '暂停' : '播放'} disabled={!duration}
              onClick={() => meter?.playing ? send({ playing: false }) : play()}>
              {meter?.playing ? <Pause size={15} /> : <Play size={15} />}</button>
            <time>{clock(now)} / {duration ? clock(duration) : '读取中'}</time>
            <div className="glx-clip-track">
              <i style={{ left: here + '%', width: (there - here) + '%' }} />
              <input aria-label="原片播放头" type="range" min={0} max={duration ?? 0} step=".001"
                value={now} disabled={!duration} onChange={e => { setSelected(undefined); seek(e.currentTarget.valueAsNumber) }} />
            </div>
            <button type="button" disabled={!duration} onClick={() => modifySegment({ start: round(now) })}>设为入点</button>
            <button type="button" disabled={!duration} onClick={() => modifySegment({ end: Math.min(duration!, round(now)) })}>设为出点</button>
          </div>
          <ClipRange start={start} end={end} update={(start, end) => { setSelected(undefined); modifySegment({ start, end }, 'range') }}
            cancel={() => {
              const restored = steps.cancelField('range')
              if (restored) props.onDirtyChange(!!restored.draft)
            }} preview={() => play(true)} />
          <div className="glx-clip-bar">
            <label>播放倍速<select value={rate} onChange={e => modifySegment({ rate: Number(e.target.value) })}>
              {[...new Set([.25, .5, .75, 1, 1.25, 1.5, 2, 3, 4, rate])].sort((a,b) => a - b).map(v => <option key={v} value={v}>{v}×</option>)}
            </select></label>
            <Volume value={volume} onPreview={value => send({ volume: value })} onCommit={volume => modifySegment({ volume })} />
            <label><input type="checkbox" checked={muted} onChange={e => modifySegment({ muted: e.target.checked })} />静音</label>
            <small>片段 {clock(elapsed)} / {stop == null || start >= stop ? '—' : clock((stop - start) / rate)}</small>
          </div>
        </fieldset>
      </div>
      <aside>
        {!audio && <fieldset disabled={blocked || !duration} className="glx-clip-sequence">
          <div className="glx-clip-caption">
            <strong>成片 · {clock(total)}</strong>
            <button type="button" onClick={() => void previewAll()}>预览成片</button>
          </div>
          <div role="group" aria-label="剪辑顺序" className="glx-clip-parts">
            {rows.map(({ segment: part, index: i }) => <button type="button" key={i} aria-pressed={i === current}
              aria-label={'片段 ' + (i + 1)} onClick={() => selectSegment(i, part.start)}>
              <b>{i + 1}</b> {clock(part.start)} – {clock(part.end)} <small>{part.rate}×</small>
            </button>)}
          </div>
          <div className="glx-clip-bar">
            <button type="button" disabled={now - start < minClip || (stop ?? 0) - now < minClip}
              title="在播放头分割" onClick={() => cut({ type: 'split', at })}><Scissors size={15}/>分割</button>
            <button type="button" aria-label="前移片段" title="前移片段" disabled={!current}
              onClick={() => cut({ type: 'move', index: current, to: current - 1 })}><ArrowLeft size={15}/></button>
            <button type="button" aria-label="后移片段" title="后移片段" disabled={current === rows.length - 1}
              onClick={() => cut({ type: 'move', index: current, to: current + 1 })}><ArrowRight size={15}/></button>
            <button type="button" aria-label="复制片段" title="复制片段"
              onClick={() => cut({ type: 'duplicate', index: current })}><Copy size={15}/></button>
            <button type="button" aria-label="删除片段" title="删除片段" disabled={rows.length === 1}
              onClick={() => cut({ type: 'delete', index: current })}><Trash2 size={15}/></button>
          </div>
          <div className="glx-clip-bar">
            {edit.poster && <img alt="当前封面" src={edit.poster} />}
            <button type="button" onClick={() => void applyCommand({ posterTime: now }).catch(fail)}>当前帧设为封面</button>
            {edit.poster && <button type="button" aria-label="移除封面" title="移除封面"
              onClick={() => change({ poster: undefined })}><Trash2 size={15}/></button>}
          </div>
          <VideoAudioTools value={timeline.audio} disabled={blocked} time={at} duration={total} revision={version}
            onChange={audio => change(timelinePatch({ ...timeline, audio }))} />
        </fieldset>}
        <details>
          <summary>播放设置</summary>
          <fieldset className="glx-clip-playback" disabled={blocked}>
            {!audio && <label>画面适配<select value={edit.fit} onChange={event => change({ fit: event.target.value as Draft['fit'] })}>
              <option value="contain">完整显示</option><option value="cover">铺满并裁切</option><option value="fill">拉伸填满</option>
            </select></label>}
            <label><input type="checkbox" checked={edit.controls} onChange={event => change({ controls: event.target.checked })}/>显示播放控件</label>
            <label><input type="checkbox" checked={edit.autoplay} onChange={event => change({ autoplay: event.target.checked })}/>自动播放</label>
            <label><input type="checkbox" checked={edit.loop} onChange={event => change({ loop: event.target.checked })}/>循环播放</label>
          </fieldset>
        </details>
        <div className="glx-clip-caption">
          <strong>字幕</strong>
          <button type="button" disabled={blocked || !duration} onClick={() => void addCaption()}>添加字幕</button>
          <label className="glx-clip-import">导入 VTT<input type="file" accept=".vtt,text/vtt" aria-label="导入 VTT"
            disabled={blocked || !!changedText} onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void loadTrack(file)
            }}/></label>
        </div>
        <fieldset disabled={blocked}>
          <select aria-label="字幕文件" disabled={!!changedText} value={captions ?? ''}
            onChange={e => change({ captions: e.target.value || undefined, imported: undefined, edits: {}, offset: 0 })}>
            <option value="">无字幕</option>
            {Object.keys(project.files).filter(path => /\.vtt$/i.test(path)).map(path => <option key={path}>{path}</option>)}
            {edit.imported && captions && !Object.hasOwn(project.files, captions) && <option>{captions}</option>}
          </select>
          {usage.length > 0 && <details><summary>字幕使用处（{usage.length}）</summary>
            {usage.map((u, i) => <div key={i}>{u.label}</div>)}</details>}
          {track && <>
            <label>字幕偏移（秒）<input type="number" step="0.1" value={offset}
              onChange={e => change({ offset: Number(e.currentTarget.value) }, 'offset')} /></label>
            <small>按原片时间对轴。点击时间可定位并引用此句。{track.simplified && '保留原字幕标记，预览显示纯文字。'}
              {track.skipped.length ? '保留 ' + track.skipped.length + ' 条无法解析的字幕。' : ''}</small>
          </>}
        </fieldset>
        <DismissibleError message={issue} />
        <div className="glx-clip-cues">
          {track?.cues.map((c, i) => <div key={i} data-active={c.start + offset <= now && now < c.end + offset}>
            <button type="button" aria-pressed={selected === i} onClick={() => { setSelected(i); seek(c.start + offset) }}>
              {clock(c.start + offset)} – {clock(c.end + offset)}</button>
            <textarea rows={2} aria-label={'第 ' + (i + 1) + ' 条字幕'} value={edits[i] ?? track.parts[i].raw}
              readOnly={blocked} onFocus={() => setSelected(i)}
              onChange={e => change({ edits: { ...edits, [i]: e.currentTarget.value } }, 'cue:' + i)} />
            {focusCue === i && <div className="glx-clip-bar">
              <button type="button" disabled={blocked || now >= c.end + offset}
                onClick={() => void applyCommand({ updateCaptions: [{ index: i, start: round(now) }] }).catch(fail)}>本句从此开始</button>
              <button type="button" disabled={blocked || now <= c.start + offset}
                onClick={() => void applyCommand({ updateCaptions: [{ index: i, end: round(now) }] }).catch(fail)}>本句到此结束</button>
            </div>}
          </div>)}
        </div>
        {captions && <button type="button" disabled={blocked} onClick={() => change({ captions: undefined, imported: undefined, edits: {}, offset: 0 })}>移除字幕</button>}
      </aside>
    </div>
    {shared.prompt}
  </section>
  <MediaAssistant context={context} suggestions={[
    includeAudio ? '把选段原声转写为带时间码的字幕' : '帮我润色选段字幕，保留时间码',
    audio ? '把当前片段调成 1.25 倍速' : '推荐一帧作为封面并说明理由',
    '保留前半段原速，后半段加快到 1.5 倍速',
  ].filter((_, i) => !audio || i !== 2)}>
    <div className="glx-clip-evidence">
      {!audio && <span>发送时附选段画面和字幕</span>}
      <label><input type="checkbox" checked={includeAudio} onChange={e => setIncludeAudio(e.target.checked)}/>附选段原声（最多前 60 秒）</label>
    </div>
  </MediaAssistant>
  </div>
})
