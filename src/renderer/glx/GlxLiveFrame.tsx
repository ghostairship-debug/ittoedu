import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ProjectData } from '../../core/v2/guolingProject'
import type { FramePatch } from '../../shared/html/v2/glxFrameControl'
import { mayKeepRunning } from '../../shared/html/v2/glxGesturePreview'
import { glxPreviewSandbox, glxPreviewStorageOrigin, temporaryGlxStorage, temporaryStorageNotice } from '../../shared/html/v2/glxPreviewSandbox'
import { framePatches, sameFrameInputs } from './glxLiveFramePatch'
import { useSharedPage, type SharedPage } from './glxPageSessions'
import { GlxLocatorLayer } from './GlxLocatorLayer'
import { clearPreviewIssues, notePreviewIssue } from './glxPreviewIssues'
import './glxLiveFrame.css'

type Projection = { source: string; project: ProjectData; revision: number }
type Snapshot = Projection & { url?: string }
type Settings = Map<string, string | boolean>
type Props = Projection & {
  url: string; committed?: Projection
  requestFull?(revision: number): void
  shared?: SharedPage
  path: string; playing: boolean; livePage?: boolean; active: boolean; pageId: string; blockId?: string; stateId?: string | null
  onError(message: string): void
}
type Pending = { request: number; edits: FramePatch[]; next: Snapshot; attempted: string }
type Failure = { revision: number; url?: string; reason: string; uncertain?: string }
let sequence = 0

// Only the actual, acknowledged source can supply offsets for a frozen visual reference.
const editableFrames = new WeakMap<HTMLIFrameElement, Snapshot>()
export function liveFrameSource(frame: HTMLIFrameElement) {
  return editableFrames.get(frame)
}

/** A new URL authorizes the next load. Ordinary revisions never navigate an
 * active frame. Serialize patches against the last acknowledged projection. */
export function GlxLiveFrame(props: Props) {
  const [run, setRun] = useState(0)
  const settings = useRef<Settings | undefined>(undefined)
  const reload = useCallback(() => setRun(value => value + 1), [])
  const [visited, markVisited] = useState(props.active)
  if (!visited && !props.active) return null
  if (!visited) markVisited(true)
  return <Instance key={run + ':' + (glxPreviewStorageOrigin(props.url) ?? '')} {...props} reload={reload} settings={settings} />
}

function Instance({ url, committed, requestFull, path, pageId, blockId, stateId, active, playing, livePage, shared, onError, reload, settings, ...compiled }:
  Props & { reload(): void; settings: RefObject<Settings | undefined> }) {
  const { source, project, revision } = committed ?? compiled
  const frame = useRef<HTMLIFrameElement>(null)
  const [src] = useState(url)
  // Commit the iframe viewport before a local document runs its first
  // script. On a fast remount Chromium can otherwise report 0 × 0 until
  // load and skip the initial resize notification altogether.
  useLayoutEffect(() => { frame.current?.getBoundingClientRect() }, [])
  const [storageNotice, showStorageNotice] = useState(() => temporaryGlxStorage(src))
  const [ready, setReady] = useState(false)
  const [applied, setApplied] = useState<Snapshot>({ url, ...compiled })
  const [pending, send] = useState<Pending>()
  const [failure, fail] = useState<Failure>()
  const started = useRef(false)
  const entered = useRef(false)
  const enteredState = useRef<string | undefined>(undefined)
  // A patch acknowledged before compilation already represents this revision.
  // Registering its URL must not tear down a new selection or send it twice.
  const failed = failure?.revision === revision && (!failure.url || failure.url === url)
  const stale = !committed && failed
  const syncing = !stale && (!ready || !!pending || applied.revision !== revision || applied.url !== undefined && applied.url !== url)
  // Continuing a trial uses the existing program and its local state. The
  // stale marker still excludes it from authoring and current-project routes.
  useLayoutEffect(() => {
    if (!ready || !settings.current) return
    frame.current?.contentWindow?.postMessage({ type:'glx.edit.settings', restore:settings.current }, '*')
    settings.current = undefined
  }, [ready, settings])
  const arrived = useSharedPage(frame, active && ready && !syncing && !stale, pageId, shared)
  const play = active && playing && !syncing && (arrived || stale)
  const editable = active && !playing && !stale && !syncing && arrived
  // The revised source may already have removed the old program's timer.
  const oldClock = useMemo(() => stale && mayKeepRunning(applied.source), [stale, applied.source])
  useLayoutEffect(() => {
    const current = frame.current
    if (!current || !editable) return
    editableFrames.set(current, applied)
    return () => { editableFrames.delete(current) }
  }, [editable, applied])
  useLayoutEffect(() => {
    if (play) started.current = true
    if (ready) frame.current?.contentWindow?.postMessage({ type: 'glx.edit.control', playing: play, editable }, '*')
  }, [ready, play, editable])
  // A pause, camera move or temporary author visit never replays page entry.
  useLayoutEffect(() => {
    if (!ready || livePage === undefined || livePage && !play) return
    if (entered.current !== livePage) {
      entered.current = livePage
      frame.current?.contentWindow?.postMessage({ type: livePage ? 'glx.pageshow' : 'glx.pagehide' }, '*')
    }
    const state = livePage && project.canvas.states.find(s => s.pageId === pageId && (stateId === undefined ? s.initial : s.id === stateId))
    if (state && enteredState.current !== state.id)
      frame.current?.contentWindow?.postMessage({ type:'glx.statechange', id:state.id, sourceIds:state.sourceIds }, '*')
    enteredState.current = state ? state.id : undefined
  }, [ready, livePage, play, stateId, project, pageId])

  useLayoutEffect(() => {
    if (!active || !ready || pending) return
    if (committed && failed) {
      requestFull?.(revision)
      return
    }
    // Once page structure changes, the old program no longer implements
    // the selected card. A paused trial must not strand the author there.
    function replaceProgram() {
      const { port1, port2 } = new MessageChannel()
      const stop = () => { clearTimeout(timer); port1.close() }
      const timer = window.setTimeout(() => { stop(); reload() }, 400)
      port1.onmessage = ({ data }) => {
        stop()
        if (data instanceof Map && data.size) settings.current = data
        reload()
      }
      frame.current?.contentWindow?.postMessage({ type:'glx.edit.settings' }, '*', [port2])
      return stop
    }
    const newProgram = shared && !playing && applied.source !== source
    if (stale && newProgram) return replaceProgram()
    if (stale && !started.current) return reload()
    if (stale || !syncing) return
    const next = { url: committed ? undefined : url, source, project, revision }
    const uncertain = failure?.uncertain
    const rejected = (reason: string) => {
      // Only a URL for this exact revision can authorize a navigation.
      if (committed) {
        // Remember the unsupported transition. Once its URL arrives, avoid
        // another full diff and use the same recovery as a rejected patch.
        if (requestFull) fail({ revision, reason, uncertain })
        return
      }
      if (newProgram) return replaceProgram()
      if (started.current) fail({ revision, url, reason, uncertain })
      else reload()
    }
    // A failed receipt leaves the DOM uncertain. On undo, verify the reverse
    // patch too, even if the source is once again the acknowledged version.
    if (uncertain !== undefined && source !== applied.source && source !== uncertain) return rejected('上次修改未得到确认')
    if (committed || url !== applied.url || uncertain !== undefined) {
      if (!sameFrameInputs(applied.project, project, path, pageId)) return rejected('依赖或跳转已变化')
      const baseline = uncertain !== undefined && source === applied.source ? uncertain : applied.source
      const edits = framePatches(baseline, source, project, path, frame.current ?? undefined)
      if (!edits) return rejected('结构或程序已变化')
      if (edits.length) return send({ request: ++sequence, edits, next, attempted: uncertain ?? source })
    }
    fail(undefined)
    setApplied(next)
  }, [active, ready, pending, stale, syncing, !!committed, failed, url, source, project, revision, applied, failure, path, pageId, reload, playing, !!shared, settings, requestFull])

  useLayoutEffect(() => {
    if (!pending) return
    const target = frame.current!.contentWindow!
    const { next, request, edits, attempted } = pending
    const finish = (ok: boolean, unchanged = false) => {
      if (ok) { setApplied(next); fail(undefined) }
      else if (unchanged) fail({ revision: next.revision, url: next.url, reason: '当前文字来源已变化', uncertain: failure?.uncertain })
      else fail({ revision: next.revision, url: next.url, uncertain: attempted, reason: '局部修改未得到确认' })
      send(undefined)
    }
    function receive(event: MessageEvent) {
      const m = event.data
      if (event.source === target && m?.type === 'glx.edit.result' && m.request === request && m.revision === next.revision)
        finish(m.ok === true, m.unchanged === true)
    }
    window.addEventListener('message', receive)
    const timer = window.setTimeout(() => finish(false), 2500)
    target.postMessage({ type: 'glx.edit.patch', revision: next.revision, request, patches: edits }, '*')
    return () => { clearTimeout(timer); window.removeEventListener('message', receive) }
  }, [pending])

  useLayoutEffect(() => {
    const current = frame.current
    if (current) return () => clearPreviewIssues(current)
  }, [applied.source])

  useLayoutEffect(() => {
    function receive(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow) return
      if (event.data?.type === 'glx.edit.previewIssue') notePreviewIssue(frame.current, applied.source, event.data.message)
      if (event.data?.type === 'glx.edit.mediaBlocked') {
        const message = '媒体未能自动继续，请在画面中手动播放。'
        notePreviewIssue(frame.current, applied.source, message)
        onError(message)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [onError, applied.source])

  return <>
    <iframe ref={frame} className="glx-frame" title={path} sandbox={glxPreviewSandbox(src)} src={src}
      data-edit-revision={editable ? applied.revision : undefined}
      inert={!play} data-stale={stale || undefined} data-syncing={syncing || !arrived || undefined}
      onLoad={() => setReady(true)} />
    {active && !playing && !blockId && !ready && <div className="glx-preparing">正在载入原件…</div>}
    {editable && <GlxLocatorLayer frame={frame} />}
    {play && storageNotice && <div className="glx-frame-refresh" role="status">
      {temporaryStorageNotice}<button type="button" onClick={() => showStorageNotice(false)}>知道了</button>
    </div>}
    {stale && <div className="glx-frame-refresh" role="status" title={failure.reason} onPointerDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      <span>原稿已改，交付使用新稿。{failure.uncertain !== undefined ? '画面更新尚未确认，可能只更新了部分内容' :
        failure.reason + '，' + (play ? '正在试玩旧画面' : '继续运行会保留旧画面')}。重载会清空此处进度。
        {!play && oldClock && '旧程序仍可能运行。'}</span>
      <button type="button" onClick={reload}>重载此处</button>
    </div>}
  </>
}
