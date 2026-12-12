import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Clapperboard, Copy, Download, FileArchive, Film, ImagePlus, Pause, Play, Redo2, RotateCcw, Scissors, Square, Trash2, Undo2 } from 'lucide-react'
import { archiveStory, emptyStory, frameSizes, maxShots, maxSources, minSeconds, moveShot, openStoryArchive, storyboardTypes, storyPrompt, storyTime, storyTimeline, validateStory, type Story, type StoryProject, type StoryShot } from './storyboard'
import { loadDesign } from './designStorage'
import { designPng } from './designRender'
import { readStoryDraft, saveStoryDraft, type StoryDraft } from './storyboardStorage'
import { inspectShot, playStory, preparePreview, webmSupported } from './storyboardMedia'
import './studioStoryboard.css'

interface Props {
  workspaceId: string
  onInsert(text: string): void
}

const message = (error: unknown) => error instanceof Error ? error.message : '无法完成分镜操作。'
const round = (s: number) => Math.round(s * 1000) / 1000

function Seconds({ label, min, max, value, onChange }: {
  label: string; min: number; max: number; value: number; onChange(s: number): void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  return <label>{label}<input type="number" step="0.1" value={draft} min={min} max={max}
    onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
    onBlur={() => {
      const next = draft.trim() && Number.isFinite(Number(draft)) ? round(Math.min(max, Math.max(min, Number(draft)))) : value
      setDraft(String(next))
      if (next !== value) onChange(next)
    }}/></label>
}

function ShotPanel({ shot, index, count, splitAt, onPatch, onMove, onDuplicate, onRemove, onSplit }: {
  shot: StoryShot; index: number; count: number; splitAt: number
  onPatch(patch: Partial<StoryShot>): void; onMove(to: number): void; onDuplicate(): void; onRemove(): void; onSplit(): void
}) {
  const isVideo = shot.duration !== null
  return <aside className="story-inspector">
    <div className="studio-row"><strong>镜头 {index + 1}</strong><span>{storyTime(shot.end - shot.start)}</span></div>
    <p title={shot.name}>{shot.name}</p>
    <div className="story-fields">
      {isVideo && <Seconds label="入点（秒）" min={0} max={shot.end - minSeconds} value={shot.start} onChange={start => onPatch({ start })}/>}
      <Seconds label={isVideo ? '出点（秒）' : '停留时长（秒）'} min={shot.start + minSeconds} max={shot.duration ?? 3600}
        value={shot.end} onChange={end => onPatch({ end })}/>
    </div>
    {isVideo && <div className="studio-row">
      <label><input type="checkbox" checked={shot.muted} onChange={e => onPatch({ muted: e.target.checked })}/> 静音</label>
      <button type="button" onClick={() => onPatch({ start: 0, end: shot.duration! })}><RotateCcw size={13}/>恢复全片</button>
    </div>}
    <label>画面适配<select value={shot.fit} onChange={event => onPatch({ fit: event.target.value as StoryShot['fit'] })}>
      <option value="contain">完整显示</option><option value="cover">裁切铺满</option>
    </select></label>
    <label>镜头字幕<textarea maxLength={300} rows={4} value={shot.caption} placeholder="在这段画面底部显示…" onChange={e => onPatch({ caption: e.target.value })}/></label>
    <div className="story-actions">
      <button type="button" onClick={() => onMove(index - 1)} disabled={!index}><ArrowLeft size={15}/>前移</button>
      <button type="button" onClick={() => onMove(index + 1)} disabled={index >= count - 1}>后移<ArrowRight size={15}/></button>
      <button type="button" onClick={onDuplicate} disabled={count >= maxShots}><Copy size={15}/>复制</button>
      <button type="button" onClick={onSplit} title="将播放头移至镜头中间进行分割"
        disabled={count >= maxShots || splitAt - shot.start < minSeconds || shot.end - splitAt < minSeconds}><Scissors size={15}/>分割</button>
      <button type="button" onClick={onRemove}><Trash2 size={15}/>删除镜头</button>
    </div>
  </aside>
}

async function saveFile(story: Story, extension: 'webm' | 'zip', bytes: Uint8Array) {
  if (!window.desktopAPI) throw new Error('请在桌面版果铃中导出文件。')
  const name = story.title.trim().replace(/[\\/:*?"<>|]/g, '_') || '未命名分镜'
  return window.desktopAPI.exportBinary({ extension, bytes, suggestedName: name + '.' + extension })
}

type Job = '正在导入' | '正在预览' | '正在合成' | '正在打包'
type Snapshot = { project: StoryProject; time: number }

export function StudioStoryboard(props: Props) {
  return <WorkspaceStoryboard key={props.workspaceId} {...props} />
}

function WorkspaceStoryboard({ workspaceId, onInsert }: Props) {
  const [project, setProject] = useState<StoryProject>(emptyStory)
  const [posters, setPosters] = useState<Record<string, string>>({})
  const [cursor, setCursor] = useState(0)
  const [job, setJob] = useState<Job | ''>('')
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [storageError, setStorageError] = useState('')
  const [saved, setSaved] = useState(false)
  const [status, setStatus] = useState('')
  const [confirm, setConfirm] = useState<StoryProject>()
  const draft = useRef<StoryDraft>({ ...project, revision: null })
  const operation = useRef<AbortController | null>(null)
  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[]; editing?: string }>({ undo: [], redo: [] })
  const canvas = useRef<HTMLCanvasElement>(null)
  const timeline = useRef<HTMLDivElement>(null)
  const add = useRef<HTMLInputElement>(null), open = useRef<HTMLInputElement>(null)
  const dragging = useRef<number | null>(null)
  const { story, media } = project
  const rows = storyTimeline(story.shots), total = rows.at(-1)?.end ?? 0
  const position = cursor >= total - .00001 ? rows.length - 1 : rows.findIndex(row => cursor < row.end - .00001)
  const current = rows[position]
  const shot = current?.shot
  const [width, height] = frameSizes[story.ratio]
  const busy = !!job || !!confirm || !ready
  const playing = job === '正在预览' || job === '正在合成'

  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal
    void readStoryDraft(workspaceId).then(async data => {
      if (signal.aborted) return
      draft.current = data
      setProject(data)
      setReady(true)
      setSaved(true)
      for (const [id, file] of data.media) {
        const { poster } = await inspectShot(file, data.story.shots.find(s => s.asset === id)!.name, signal)
        if (!signal.aborted) setPosters(prev => ({ ...prev, [id]: poster }))
      }
    }).catch(e => { if (!signal.aborted) setError(message(e)) })
    return () => { controller.abort(); operation.current?.abort() }
  }, [workspaceId])

  const previewAt = current ? Math.max(shot.start, Math.min(shot.end - .001, shot.start + cursor - current.start)) : 0
  const previewSource = shot && media.get(shot.asset)
  const from = shot?.duration ? previewAt : 0
  const renderPreview = useRef<Awaited<ReturnType<typeof preparePreview>> | null>(null)
  const selected = useRef(shot)
  useLayoutEffect(() => {
    selected.current = shot
    if (!canvas.current || !previewSource || playing) return
    const abort = new AbortController()
    const target = canvas.current
    const timer = window.setTimeout(() => {
      void preparePreview(previewSource, from, abort.signal).then(render => {
        if (abort.signal.aborted) return
        renderPreview.current = render
        render(target, selected.current)
      }).catch(e => { if (!abort.signal.aborted) setError(message(e)) })
    }, 35)
    return () => { clearTimeout(timer); abort.abort(); renderPreview.current = null }
  }, [previewSource, from, playing])
  useLayoutEffect(() => {
    selected.current = shot
    if (shot && canvas.current && !playing) renderPreview.current?.(canvas.current, shot)
  }, [shot, width, height, playing])
  useEffect(() => {
    timeline.current?.querySelector('[aria-pressed=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [position])

  function commit(next: StoryProject, time: number, editing?: string, restore = false) {
    const before = draft.current
    try {
      const checked = validateStory(next.story, next.media)
      const steps = history.current
      if (!restore) {
        if (!editing || editing !== steps.editing) {
          steps.undo.push({ project: before, time: cursor })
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
      void saveStoryDraft(workspaceId, before, changed).then(() => {
        if (draft.current === changed) setSaved(true)
      }).catch(e => setStorageError(previous => previous || message(e)))
    } catch (e) { setError(message(e)) }
  }
  function undo(redo: boolean) {
    const { undo, redo: future } = history.current
    const target = (redo ? future : undo).pop()
    if (!target) return
    const opposite = redo ? undo : future
    opposite.push({ project, time: cursor })
    commit(target.project, target.time, undefined, true)
  }
  function setShots(shots: StoryShot[], to: number, editing?: string) {
    const row = storyTimeline(shots)[Math.min(to, shots.length - 1)]
    commit({ story: { ...story, shots }, media }, editing ? cursor : row?.start ?? 0, editing)
  }
  function move(from: number, to: number) { setShots(moveShot(story.shots, from, to), to) }

  async function run(label: Job, action: (signal: AbortSignal) => Promise<void>) {
    if (operation.current || !ready || confirm) return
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
      setCursor(from)
      const bytes = await playStory(canvas.current!, project, from, record, setCursor, signal)
      signal.throwIfAborted()
      setCursor(total)
      if (bytes && await saveFile(story, 'webm', bytes)) setStatus('视频已导出')
    })
  }
  function importFiles(input: File[] | 'design') {
    if (!input.length) return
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
  return <section className="storyboard" aria-label="视频分镜" onBlur={() => { history.current.editing = undefined }}
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
    onDrop={e => {
      if (e.dataTransfer.files.length) { e.preventDefault(); if (!busy) importFiles(Array.from(e.dataTransfer.files)) }
    }}>
    <input ref={add} hidden multiple aria-label="添加本机素材" type="file" accept={storyboardTypes.join(',')}
      onChange={e => { importFiles(Array.from(e.target.files ?? [])); e.target.value = '' }}/>
    <input ref={open} hidden aria-label="选择分镜工程" type="file" accept=".zip"
      onChange={e => { const file = e.target.files?.[0]; if (file) importProject(file); e.target.value = '' }}/>
    <div className="studio-toolbar">
      <input aria-label="分镜标题" disabled={busy} value={story.title} maxLength={125} placeholder="未命名分镜"
        onChange={e => commit({ story: { ...story, title: e.target.value }, media }, cursor, 'title')}/>
      <select aria-label="画幅" disabled={busy} value={story.ratio} onChange={e => commit({
        story: { ...story, ratio: e.target.value as Story['ratio'] }, media }, cursor)}>
        {Object.keys(frameSizes).map(key => <option key={key}>{key}</option>)}
      </select>
      <button type="button" aria-label="撤销分镜编辑" onClick={() => undo(false)} disabled={busy || !history.current.undo.length}><Undo2 size={16}/></button>
      <button type="button" aria-label="重做分镜编辑" onClick={() => undo(true)} disabled={busy || !history.current.redo.length}><Redo2 size={16}/></button>
      <span/>
      <button type="button" disabled={busy} onClick={() => add.current?.click()}><ImagePlus size={16}/>添加素材</button>
      <button type="button" disabled={busy} onClick={() => importFiles('design')} title="将该工作区当前设计的已保存画面作为新镜头，后续修改互不影响">加入当前设计</button>
      <button type="button" disabled={busy} onClick={() => open.current?.click()}><FileArchive size={15}/>打开工程</button>
      <button type="button" disabled={busy || !rows.length} onClick={() => void run('正在打包', async signal => {
        const bytes = await archiveStory(project)
        signal.throwIfAborted()
        if (await saveFile(story, 'zip', bytes)) setStatus('工程与素材已打包')
      })}><Download size={15}/>导出工程</button>
      <button type="button" className="studio-run" disabled={busy || !rows.length || !webmSupported()} onClick={() => play(true)}
        title={webmSupported() ? '本机实时合成，合成期间请保持窗口可见' : '当前环境不支持 WebM 录制'}><Film size={16}/>导出 WebM</button>
    </div>
    {(storageError || error) && <div className="story-alert" role="alert">{storageError || error}</div>}
    {confirm && <div className="story-confirm">打开「{confirm.story.title || '未命名分镜'}」将替换当前分镜，包括 {rows.length} 个镜头。
      <button type="button" onClick={() => setConfirm(undefined)}>取消</button>
      <button type="button" className="studio-run" onClick={() => { commit(confirm, 0); setConfirm(undefined) }}>确认打开</button>
    </div>}
    <div className="story-work">
      <div className="story-preview">
        {shot ? <canvas width={width} height={height} ref={canvas} aria-label="分镜合成预览"/> :
          <div className="story-empty">
            <Clapperboard size={40} strokeWidth={1.5}/>
            <strong>{ready ? '拖入图片或视频，编排第一组镜头' : '正在读取本机分镜'}</strong>
            <span>支持 JPG、PNG、WebP、MP4、WebM 和 OGG，合计最多 128 MB</span>
            <button className="studio-run" type="button" disabled={busy} onClick={() => add.current?.click()}>选择本机文件</button>
          </div>}
      </div>
      {shot && <fieldset disabled={busy} className="story-inspector-host">
        <ShotPanel key={shot.id} shot={shot} index={position} count={rows.length} splitAt={splitAt}
          onPatch={patch => {
            const next = [...story.shots]
            next[position] = { ...shot, ...patch }
            setShots(next, position, 'caption' in patch ? 'caption-' + shot.id : undefined)
          }}
          onMove={to => move(position, to)}
          onDuplicate={() => {
            const next = [...story.shots]
            next.splice(position + 1, 0, { ...shot, id: crypto.randomUUID() })
            setShots(next, position + 1)
          }}
          onRemove={() => setShots(story.shots.filter(s => s.id !== shot.id), position)}
          onSplit={() => {
            const next = [...story.shots]
            const right = shot.duration === null ? { end: round(shot.end - splitAt) } : { start: splitAt }
            next.splice(position, 1, { ...shot, end: splitAt }, { ...shot, id: crypto.randomUUID(), ...right })
            setShots(next, position + 1)
          }}/>
      </fieldset>}
    </div>
    {rows.length > 0 && <div className="story-timeline">
      <div className="story-controls">
        <button type="button" aria-label="回到片头" disabled={busy} onClick={() => setCursor(0)}><RotateCcw size={14}/></button>
        {playing ? <button type="button" onClick={() => operation.current?.abort()}>
          {job === '正在合成' ? <><Square size={14}/>取消合成</> : <><Pause size={14}/>暂停</>}
        </button> : <button type="button" disabled={busy} onClick={() => play(false)}><Play size={14}/>播放</button>}
        <time>{storyTime(cursor)}</time>
        <input type="range" aria-label="播放位置" min={0} max={total} step=".01" value={cursor} disabled={busy}
          onChange={e => setCursor(Number(e.currentTarget.value))}/>
        <time>{storyTime(total)}</time>
      </div>
      <div className="story-clips" ref={timeline} role="list" aria-label="镜头序列">
        {rows.map(({ shot: item, start, end }, i) =>
          <div role="listitem" key={item.id} style={{ width: Math.min(340, 92 + (end - start) * 17) }}>
            <button type="button" aria-pressed={i === position} title={item.name + ' · 拖动调整顺序'}
              onClick={() => setCursor(start)} disabled={busy} draggable={!busy}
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
              <strong>{item.caption.trim() || item.name}</strong>
              {i === position && <i style={{ left: ((cursor - start) / (end - start) * 100) + '%' }}/>}
            </button>
          </div>)}
      </div>
    </div>}
    <footer className="studio-footer">
      <span role="status">{job || status || (storageError ? '本机未保存' : saved ? '已保存在本机' : ready ? '保存中…' : '')} · {rows.length} 个镜头</span>
      <span>{job === '正在合成' ? '正在本机实时合成，请保持窗口可见' : '仅将镜头时间、文件名与字幕写入 AI 草稿'}</span>
      <button type="button" className="studio-run" disabled={busy || !rows.length} onClick={() => { try { onInsert(storyPrompt(story)) } catch (e) { setError(message(e)) } }}>分镜写入草稿</button>
    </footer>
  </section>
}
