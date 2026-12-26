import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CalendarClock, Pause, Play, Trash2 } from 'lucide-react'
import type { ExecutionDesktopAPI } from '../../../shared/workbench/executionDesktop'
import type { ExecutionSettingsView } from '../../../shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../../shared/workbench/executionSettingsDesktop'
import { addStudioTask, changedEvent, checkStudioReceipts, nextStudioTime, pendingStudioReceipt, readStudioTasks, scheduleKey, scheduleRoute,
  scheduleZone, tickStudioTasks, updateStudioTasks, type StudioFrequency, type StudioTask } from './studioScheduleStore'
import './studioSchedule.css'

interface StudioScheduleProps {
  workspaceId: string
  api: ExecutionDesktopAPI
  settingsAPI: ExecutionSettingsAPI | undefined
  settings?: ExecutionSettingsView | null
  onCreated(): void
}

const labels = { once: '仅一次', daily: '每天', weekly: '每周' }
const states = { preparing: '准备中', submitting: '提交中', queued: '排队中', running: '运行中', completed: '已完成',
  failed: '失败', partial: '部分完成', stopped: '已停止', missed: '已错过', unknown: '回执未确认' }
const scheduleError = 'guoling:studio:schedule-error'
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : '无法读取本机计划。'

/** The mounted assistant owns the clock, not the dialog. No host daemon, background wakeup or catch-up. */
export function StudioClock({ workspaceId, api, settingsAPI, onCreated }: StudioScheduleProps) {
  const created = useRef(onCreated)
  created.current = onCreated
  useEffect(() => {
    if (!workspaceId) return
    let live = true, checking = false, lastCheck = 0
    const mountedAt = Date.now()
    const ports = { workspaceId, api, settingsAPI, onCreated: () => created.current() }
    const changed = (message: string) => window.dispatchEvent(new CustomEvent(scheduleError, { detail: { message, workspaceId } }))
    const tick = async () => {
      if (!live || checking) return
      checking = true
      try {
        await tickStudioTasks(ports, mountedAt, () => live)
        if (live && Date.now() - lastCheck >= 60000) {
          lastCheck = Date.now()
          await checkStudioReceipts(ports)
        }
      } catch (error) { if (live) changed(errorText(error)) }
      finally { checking = false }
    }
    const refresh = () => { void tick() }
    let timer: number | undefined, unsubscribe: (() => void) | undefined
    const listen = () => api.subscribe?.(event => {
      if (event.type !== 'run.end') return
      try {
        const task = readStudioTasks(workspaceId).find(item => item.last?.submissionId === event.taskId)
        if (task) void checkStudioReceipts(ports, task.id).catch(error => { if (live) changed(errorText(error)) })
      } catch (error) { if (live) changed(errorText(error)) }
    })
    // Stop when there are neither future slots nor outstanding receipts to resolve.
    const stop = () => {
      unsubscribe?.(); unsubscribe = undefined
      clearInterval(timer); timer = undefined
      document.removeEventListener('visibilitychange', refresh)
    }
    const reconcile = () => {
      try {
        const pending = readStudioTasks(workspaceId).some(task => (!task.paused && task.next !== null)
          || pendingStudioReceipt(task.last))
        if (!pending) { stop(); return }
        if (timer !== undefined) return
        timer = window.setInterval(refresh, 5000)
        unsubscribe = listen()
        document.addEventListener('visibilitychange', refresh)
        refresh()
      } catch (e) { stop(); changed(errorText(e)) }
    }
    const storage = (event: StorageEvent) => { if (!event.key || event.key === scheduleKey(workspaceId)) reconcile() }
    const local = (event: Event) => { if ((event as CustomEvent).detail === workspaceId) reconcile() }
    window.addEventListener('storage', storage)
    window.addEventListener(changedEvent, local)
    reconcile()
    return () => {
      live = false; stop()
      window.removeEventListener('storage', storage)
      window.removeEventListener(changedEvent, local)
    }
  }, [workspaceId, api, settingsAPI])
  return null
}

function localMinute(value: number) {
  const date = new Date(value)
  return new Date(value - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const dateLabel = (value: number) => new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric',
  weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** Keying by workspace prevents a half-entered instruction or consent from moving into a different workspace. */
export function StudioSchedule(props: StudioScheduleProps) {
  return <SchedulePanel key={props.workspaceId} {...props} />
}

function SchedulePanel({ workspaceId, api, settingsAPI, settings, onCreated }: StudioScheduleProps) {
  const [tasks, setTasks] = useState<StudioTask[]>([])
  const [text, setText] = useState(''), [frequency, setFrequency] = useState<StudioFrequency>('once')
  const [time, setTime] = useState(() => localMinute(Date.now() + 3600000))
  const [route, setRoute] = useState<ReturnType<typeof scheduleRoute> | null>(null)
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false)
  const [deleting, setDeleting] = useState('')
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const [routeError, setRouteError] = useState('')

  useLayoutEffect(() => {
    let live = true
    const refresh = async () => {
      try {
        if (!navigator.locks?.request) throw new Error('此环境无法独占计划，已禁用定时发送。')
        if (!settingsAPI) throw new Error('模型设置尚未就绪。')
        const next = scheduleRoute(settings ?? await settingsAPI.read())
        if (live) { setRoute(next); setRouteError('') }
      } catch (reason) {
        if (live) { setRoute(null); setRouteError(errorText(reason)) }
      }
    }
    void refresh()
    return () => { live = false }
  }, [settings, settingsAPI])
  useLayoutEffect(() => { setConfirmed(false) }, [route?.route])

  useEffect(() => {
    let live = true
    const reload = () => {
      try { setTasks(readStudioTasks(workspaceId)) }
      catch { setError('计划数据暂时不可用，已停止调度。原始数据保留在本机。') }
    }
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === scheduleKey(workspaceId)) reload() }
    const onError = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string; message: string }>).detail
      if (detail?.workspaceId === workspaceId) setError(detail.message)
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(changedEvent, reload)
    window.addEventListener(scheduleError, onError)
    reload()
    void checkStudioReceipts({ workspaceId, api, settingsAPI, onCreated }).catch(reason => { if (live) setError(errorText(reason)) })
    return () => {
      live = false
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(changedEvent, reload)
      window.removeEventListener(scheduleError, onError)
    }
  }, [workspaceId, api, settingsAPI])

  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(''); setStatus('')
    try { await action() } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  const create = () => run(async () => {
    if (!settingsAPI || !confirmed || !route || !workspaceId) return
    const first = +new Date(time)
    if (!Number.isFinite(first) || localMinute(first) !== time) throw new Error('该本地时间无效，请重新选择。')
    const current = scheduleRoute(await settingsAPI.read())
    if (current.route !== route.route) {
      setConfirmed(false); setRoute(current)
      throw new Error('模型配置已变化，请重新核对授权。')
    }
    await addStudioTask(workspaceId, first, frequency, text, current)
    setConfirmed(false); setText(''); setStatus('计划已启用，结果将在独立会话中显示。')
  })
  const changeTask = (previous: StudioTask, remove = false) => run(async () => {
    if (!remove && previous.paused) {
      if (!settingsAPI || scheduleRoute(await settingsAPI.read()).route !== previous.route ||
        scheduleZone() !== previous.zone) throw new Error('模型配置或时区已变化，请重新创建计划。')
      await checkStudioReceipts({ workspaceId, api, settingsAPI, onCreated }, previous.id)
    }
    await updateStudioTasks(workspaceId, items => {
      const index = items.findIndex(item => item.id === previous.id)
      const task = items[index]
      if (!task || task.paused !== previous.paused || task.next !== previous.next) throw new Error('计划状态已更新，请再次操作。')
      if (remove) { items.splice(index, 1); return }
      if (task.paused) {
        if (task.last?.status === 'unknown') throw new Error('上次提交回执仍未确认，计划保持暂停。请查看独立会话。')
        task.next = nextStudioTime(task, Date.now())
        if (!task.next) throw new Error('该时间已过，请新建计划。')
      }
      task.paused = !task.paused
    })
    setDeleting('')
    setStatus(remove ? '已删除计划。已提交的会话和任务保留。' : previous.paused ? '已恢复，错过的任务不会补发。' : '已暂停后续执行。')
  })

  return <section className="studio-schedule" aria-label="本地定时任务">
    <div className="studio-schedule__form">
      <h3><CalendarClock size={18} /> 定时任务</h3>
      <p className="studio-schedule__note">只在果铃打开且当前工作区已加载时运行。依照本机时区（{scheduleZone()}）执行，错过后不补发。</p>
      <fieldset disabled={busy} onChange={() => { setStatus(''); setConfirmed(false) }}>
        <label>任务内容<textarea rows={4} value={text} onChange={event => setText(event.target.value)}
          placeholder="例如，每周一整理本工作区的项目进展，在会话里列出待办。" /></label>
        <div className="studio-schedule__time">
          <label>首次运行<input type="datetime-local" value={time} min={localMinute(Date.now() + 60000)}
            onChange={event => setTime(event.target.value)} /></label>
          <label>重复<select value={frequency} onChange={event => setFrequency(event.target.value as StudioFrequency)}>
            {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
      </fieldset>
      <div className="studio-schedule__consent">
        <strong>只读 · 内置助手可用模型</strong><span>{route?.model ?? '未选择模型'}</span>
        <p>启用前，填写内容尚未保存，关闭标签页会清空。启用后，指令保存在本机。每次新建会话，不附带打开的文档。任务可读取工作区资料并发送给所选模型，可能消耗额度。更换模型配置后需重新创建计划。</p>
      </div>
      <div className="studio-schedule__actions">
        <label><input type="checkbox" checked={confirmed} disabled={busy || !route} onChange={e => setConfirmed(e.target.checked)} />
          我授权按上述计划自动提交任务</label>
        <button type="button" className="studio-schedule__create" disabled={busy || !route || !text.trim() || !time || !confirmed}
          onClick={() => void create()}>启用计划</button>
      </div>
      <DismissibleError message={routeError} />
      {error ? <DismissibleError message={error} /> : status && <p role="status">{status}</p>}
    </div>
    <div className="studio-schedule__list">
      <h3>当前工作区 · {tasks.length}</h3>
      {!tasks.length && <p className="studio-schedule__empty">尚无计划。到点后可在会话列表查看以“定时”开头的结果。</p>}
      {tasks.map(task => <article key={task.id}>
        <div className="studio-schedule__summary"><strong>{labels[task.frequency]}</strong>
          <span data-state={task.paused ? 'paused' : task.next ? 'active' : 'ended'}>{task.paused ? '已暂停' : task.next ? '已启用' : '无后续安排'}</span>
        </div>
        <p className="studio-schedule__task">{task.text}</p>
        <p>{task.model}</p>
        {task.next && <p>{task.paused ? '原定' : '下次'} · {dateLabel(task.next)}</p>}
        {task.last && <p>最近 · {dateLabel(task.last.scheduled)} · {states[task.last.status]} {task.last.message}</p>}
        {task.skipped && <p>上次任务未结束，已跳过 {dateLabel(task.skipped)}</p>}
        <div className="studio-schedule__buttons" onKeyDown={event => {
          if (deleting !== task.id || event.key !== 'Escape' || event.nativeEvent.isComposing) return
          event.preventDefault(); event.stopPropagation()
          cancelDelete.current?.focus()
          setDeleting('')
        }}>
          {deleting === task.id
            ? <button key="confirm" type="button" className="studio-schedule__remove" disabled={busy} onClick={() => void changeTask(task, true)}>确认删除计划</button>
            : task.next && <button type="button" disabled={busy} onClick={() => void changeTask(task)}>
              {task.paused ? <Play size={13} /> : <Pause size={13} />}{task.paused ? '恢复' : '暂停'}</button>}
          {/* Keep the focused delete button as cancel so a held Enter cannot confirm. */}
          <button type="button" ref={deleting === task.id ? cancelDelete : null} disabled={busy}
            onClick={() => setDeleting(deleting === task.id ? '' : task.id)}>
            {deleting === task.id ? '取消' : <><Trash2 size={13} />删除</>}
          </button>
        </div>
      </article>)}
    </div>
  </section>
}
