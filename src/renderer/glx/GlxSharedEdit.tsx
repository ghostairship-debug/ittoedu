import { useLayoutEffect, useRef, useState } from 'react'

type Scope = 'one' | 'all'

/** Ask on the first actual content change, after a placement has been identified. */
export function useGlxSharedEdit(path: string, count: number, blockId?: string, allDisabled = false) {
  const decision = useRef<Scope | undefined>(undefined)
  const pending = useRef<{ result: Promise<Scope | undefined>; resolve: (scope?: Scope) => void } | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    setOpen(false)
    return () => {
      decision.current = undefined
      pending.current?.resolve()
      pending.current = undefined
    }
  }, [path, blockId, count, allDisabled])
  useLayoutEffect(() => {
    const el = dialog.current
    if (open && el) { el.showModal(); return () => el.close() }
  }, [open])
  const choose = async () => {
    if (!blockId || count < 2) return 'all' as const
    if (decision.current) return decision.current
    if (!pending.current) {
      let resolve!: (scope?: Scope) => void
      const result = new Promise<Scope | undefined>(done => { resolve = done })
      pending.current = { result, resolve }
      setOpen(true)
    }
    return pending.current.result
  }
  const finish = (scope?: Scope) => {
    pending.current?.resolve(scope)
    pending.current = undefined
    setOpen(false)
  }
  const prompt = open && <dialog className="glx-shared-edit" ref={dialog} aria-label="选择修改范围"
    onCancel={e => { e.preventDefault(); finish() }} onKeyDown={e => e.stopPropagation()}>
    <strong>这份原件在 {count} 处使用</strong>
    <p>只改此处会为当前放置创建独立副本。{allDisabled ? '有引用已锁定，无法修改全部。' : '修改原件会同步到所有引用。'}</p>
    <div>
      <button type="button" onClick={() => finish()}>取消</button>
      <button type="button" disabled={allDisabled} onClick={() => finish('all')}>修改全部 {count} 处</button>
      <button type="button" className="glx-primary" onClick={() => finish('one')}>只改此处</button>
    </div>
  </dialog>
  return { choose, prompt, confirm: (scope: Scope) => { decision.current = scope } }
}
