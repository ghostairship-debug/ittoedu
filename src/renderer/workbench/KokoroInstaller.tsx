import { useCallback, useEffect, useRef, useState } from 'react'
import type { KokoroInstallation, LocalSpeechInventory, LocalSpeechSettingsAPI } from '../../shared/workbench/speechSettings'
import { DismissibleError } from '../ui/DismissibleError'
import './KokoroInstaller.css'

type Install = NonNullable<LocalSpeechSettingsAPI['kokoroInstallation']>
const size = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`

/** Also shows a download started by a full-access speech task. */
export function KokoroInstaller({ install, voices, onReady, disabled }: {
  install: Install
  voices: NonNullable<LocalSpeechSettingsAPI['localSpeechVoices']>
  onReady(inventory: LocalSpeechInventory): void
  disabled?: boolean
}) {
  const [state, setState] = useState<KokoroInstallation>()
  const [pending, setPending] = useState<'start' | 'cancel'>()
  const [error, setError] = useState('')
  const sequence = useRef(0)
  const request = useCallback(async (action: Parameters<Install>[0]) => {
    const ticket = ++sequence.current
    if (action !== 'status') setPending(action)
    setError('')
    try {
      const next = await install(action)
      if (ticket !== sequence.current) return
      if (next.status === 'ready') {
        const current = await voices()
        if (ticket !== sequence.current) return
        if (current.kokoro.reason) throw new Error(current.kokoro.reason)
        onReady(current)
      } else {
        setState(next)
        if (next.status === 'failed') setError(next.reason || '语音包安装失败，请重试。')
      }
    } catch (cause) {
      if (ticket !== sequence.current) return
      setState(undefined)
      setError(cause instanceof Error ? cause.message : '无法读取安装进度，请刷新状态。')
    } finally {
      if (ticket === sequence.current) setPending(undefined)
    }
  }, [install, voices, onReady])
  useEffect(() => {
    void request('status')
    return () => { ++sequence.current }
  }, [request])
  const running = state?.status === 'downloading' || state?.status === 'installing'
  useEffect(() => {
    if (!running || pending) return
    const poll = setTimeout(() => void request('status'), 500)
    return () => clearTimeout(poll)
  }, [request, state, running, pending])

  const total = state?.totalBytes ?? 0
  const received = state?.receivedBytes ?? 0
  return <div role="group" aria-label="Kokoro 离线语音包" className="kokoro-installer">
    <div className="kokoro-installer__row">
      <div>
        <strong>Kokoro 1.0 · 离线神经语音</strong>
        <p>普通话、美式英语、英式英语，共 24 种音色，可调语速。</p>
      </div>
      {running ? <button type="button" onClick={() => void request('cancel')} disabled={!!pending}>
        {pending === 'cancel' ? '正在取消…' : '取消安装'}
      </button> : state && state.status !== 'unsupported' ? <button type="button" className="primary-button"
        disabled={!!pending || disabled} onClick={() => void request('start')}>
        {pending === 'start' ? '正在准备…' : state.status === 'failed' ? '重试安装' : '下载并安装 Kokoro'}
      </button> : error && <button type="button" onClick={() => void request('status')}>刷新状态</button>}
    </div>
    {running && <div className="kokoro-installer__progress">
      <progress aria-label="Kokoro 安装进度" max={total || 1}
        value={state.status === 'downloading' && total ? received : undefined} />
      <small role="status">{state.status === 'installing' ? '正在安装语音包…'
        : `正在下载 ${size(received)} / ${size(total)}`}</small>
    </div>}
    {state?.status === 'unsupported' ? <small>{state.reason || '当前环境无法安装 Kokoro。'}</small>
      : state ? <>
        {state.status === 'cancelled' && <small role="status">已取消安装。</small>}
        {!running && <small>下载 {size(total)}，安装后约占 500 MB。安装时建议预留 1 GB 磁盘空间。</small>}
        <details><summary>下载来源与许可</summary>
          <small>从 GitHub 的 k2-fsa/sherpa-onnx 下载 Kokoro 1.0，从 python.org 和 PyPI 下载运行环境。模型采用 Apache 2.0 许可，配套组件适用各自的许可。</small>
        </details>
      </> : !error && <small>正在检查安装状态…</small>}
    <DismissibleError message={error} />
  </div>
}
