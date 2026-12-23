import { DismissibleError } from '../ui/DismissibleError'
import { createRoot } from 'react-dom/client'
import { useEffect, useRef, useState } from 'react'
import type { DocumentSnapshot } from '../../shared/workbench/document'
import './glxWorkspace.css'

function Unlock({ name, unlock, finish }: { name: string; unlock(value: string): Promise<DocumentSnapshot>; finish(value?: DocumentSnapshot): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className="glx-unlock" onCancel={event => { event.preventDefault(); if (!busy) finish() }}>
    <form onSubmit={async event => {
      event.preventDefault()
      if (busy) return
      const input = event.currentTarget.elements.namedItem('password') as HTMLInputElement
      setBusy(true)
      setMessage('')
      try { finish(await unlock(input.value)) }
      catch (error) {
        setBusy(false)
        setMessage(error instanceof Error ? error.message : '无法解锁，请核对口令。')
        input.select()
      }
    }}>
      <h2>打开受保护的工程</h2>
      <label>{name}<input required type="password" name="password" autoFocus autoComplete="off" placeholder="输入工程口令" /></label>
      <DismissibleError message={message} onDismiss={() => setMessage('')} />
      <footer><button type="button" disabled={busy} onClick={() => finish()}>取消</button><button disabled={busy}>{busy ? '正在解锁…' : '打开'}</button></footer>
    </form>
  </dialog>
}

export function unlockGlx(name: string, unlock: (passphrase: string) => Promise<DocumentSnapshot>) {
  return new Promise<DocumentSnapshot | undefined>(resolve => {
    const node = document.createElement('div')
    document.body.append(node)
    const root = createRoot(node)
    root.render(<Unlock name={name} unlock={unlock} finish={snapshot => {
      root.unmount()
      node.remove()
      resolve(snapshot)
    }} />)
  })
}

export async function openGlx(path: string) {
  const glx = window.desktopAPI?.glx
  if (!glx) throw new Error('工程服务尚未连接。')
  const initial = await glx({ type: 'open', path })
  if (initial !== 'locked') return initial
  return unlockGlx(path.split(/[\\/]/).at(-1)!, async passphrase => {
    const result = await glx({ type: 'open', path, passphrase })
    if (typeof result === 'string') throw new Error('无法打开工程，请检查文件及口令。')
    return result
  })
}
