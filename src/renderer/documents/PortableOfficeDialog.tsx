import { DismissibleError } from '../ui/DismissibleError'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileSpreadsheet, FileText, Link2, X } from 'lucide-react'
import type { PortableOfficeGroup, PortableOfficePreview } from '../../shared/workbench/portableOffice'
import './PortableOfficeDialog.css'

function sourceName(group: PortableOfficeGroup) {
  return group.embedded ? group.source + ' · ' + group.embedded.name : group.source
}

export function PortableOfficeDialog({ preview, save, close }: {
  preview: PortableOfficePreview
  save(groups: string[]): Promise<boolean>
  close(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, select] = useState(() => new Set(preview.groups.filter(group => group.kind === 'embedded' && !group.refresh).map(group => group.id)))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const count = preview.groups.flatMap(group => selected.has(group.id) ? group.consumers : [])
    .reduce((sum, consumer) => sum + consumer.count, 0)
  const includesWorkbook = preview.groups.some(group => group.kind === 'include')
  const names = new Map<string, number>()
  for (const group of preview.groups) names.set(sourceName(group), (names.get(sourceName(group)) ?? 0) + 1)
  const skipped = preview.skipped.reduce((total, item) => total + item.count, 0)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function submit() {
    if (pending || !count) return
    setPending(true); setError('')
    try {
      if (await save([...selected])) close()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending(false) }
  }
  return createPortal(<dialog ref={dialog} aria-label="另存联动 GLX" className="modal portable-office"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!pending) close() }}>
    <header><Link2 size={20} aria-hidden="true" /><h2>另存联动 GLX</h2>
      <button type="button" disabled={pending} aria-label="关闭联动副本" onClick={close}><X size={18} /></button></header>
    <div className="portable-office__body">
      {preview.groups.length ? <p>在副本里让这些文字改用工程内的原件。来源读数有变化时，请单独勾选要更新的内容。原稿和外部文件保持不变。</p>
        : <p>没有可转入工程的 Office 引用。已经在工程内联动的内容可直接用「另存独立 GLX」带走。</p>}
      {preview.groups.map(group => {
        const Icon = group.embedded || /\.xlsx$/i.test(group.source) ? FileSpreadsheet : FileText
        const name = sourceName(group)
        return <section key={group.id} className="portable-office__source">
          <label>
            <input type="checkbox" checked={selected.has(group.id)} disabled={pending}
              onChange={event => {
                const next = new Set(selected)
                if (event.target.checked) next.add(group.id)
                else next.delete(group.id)
                select(next)
              }} />
            <Icon size={17} aria-hidden="true" />
            <strong>{group.refresh && '按来源更新文字 · '}{name}{group.embedded && names.get(name)! > 1 && ' · ' + group.embedded.assetId}</strong>
            <span>{group.kind === 'include' ? '带入整本表' : '使用已有原件'}</span>
          </label>
          {group.consumers.map((item, i) => <div key={i}>
            {item.document} · {item.count} 处
            {!!item.locations.length && <small>{item.locations.join('、')}</small>}
          </div>)}
        </section>
      })}
      {includesWorkbook && <p className="portable-office__hint">勾选「带入整本表」会包含所有工作表和未显示的单元格。
        {preview.groups.some(group => group.kind === 'include' && group.embedded) && '来源为 GLX 时只带入勾选的工作簿。'}
        页面布局不变，之后可在「元素」中选择已有工作簿。</p>}
      {!!skipped && <details open><summary>{skipped} 处暂不能转换</summary>
        {preview.skipped.map((item, index) => <p key={index}>{item.document} · {item.count} 处 · {item.source}<br />{item.reason}</p>)}
      </details>}
      {(!!skipped || selected.size !== preview.groups.length) && <p>未转换的文字保持原值。取出 Office 文件后，原有的外部引用仍在。</p>}
      <DismissibleError message={error} onDismiss={() => setError('')} />
    </div>
    <div className="modal__actions">
      <button type="button" className="secondary-button" disabled={pending} onClick={close}>取消</button>
      <button type="button" className="primary-button" disabled={!count || pending} onClick={() => void submit()}>
        {pending ? '正在处理…' : '另存副本' + (count ? ' · 转入 ' + count + ' 处' : '')}
      </button>
    </div>
  </dialog>, document.body)
}
