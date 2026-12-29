import { useRef, type MouseEvent } from 'react'
import { ChevronDown } from 'lucide-react'
import { useDismissableDetails } from '../ui/useDismissableDetails'

export interface ReferenceScopeOption<Id extends string> {
  id: Id
  label: string
  available: boolean
}

export function shortReferenceName(name: string, limit = 10) {
  const title = name.replace(/\.html?$/i, '')
  const extension = title.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? ''
  const chars = Array.from(title.slice(0, title.length - extension.length))
  if (chars.length <= limit) return title
  const tail = Math.floor((limit - 1) / 2)
  const start = chars.slice(0, limit - 1 - tail).join('').replace(/[·\s_-]+$/, '')
  return start + '…' + chars.slice(-tail).join('') + extension
}

export function ReferenceFilename({ name, path }: { name: string; path?: string }) {
  const title = Array.from(shortReferenceName(name))
  const split = title.indexOf('…') + 1 || Math.ceil(title.length / 2)
  return <span className="execution-assistant__chip-label" title={path ?? name} aria-label={name}>
    <span>{title.slice(0, split).join('')}</span><span><bdi>{title.slice(split).join('')}</bdi></span>
  </span>
}

export function ReferenceScopePicker<Id extends string>({ name, path, label, caption, location, liveStatus, options, disabled, onSelect }: {
  name: string
  path?: string
  label: string
  caption?: string
  location?: string
  liveStatus?: string
  options: readonly ReferenceScopeOption<Id>[]
  disabled: boolean
  onSelect(id: Id): void
}) {
  const details = useRef<HTMLDetailsElement>(null)
  useDismissableDetails(details)
  const position = (event: MouseEvent<HTMLElement>) => {
    if (disabled) { event.preventDefault(); return }
    const rect = event.currentTarget.getBoundingClientRect()
    details.current?.style.setProperty('--reference-popup-left', `${Math.max(8, Math.min(rect.left, window.innerWidth - 288))}px`)
    details.current?.style.setProperty('--reference-popup-bottom', `${Math.max(8, window.innerHeight - rect.top + 6)}px`)
  }
  return <details className="execution-assistant__chip-scope" ref={details}>
    <summary aria-label={`切换引用范围：${name}，${label}`} title={`切换引用范围 · ${location ?? label}`} aria-disabled={disabled} onClick={position}>
      <span>{caption ?? label}</span><ChevronDown size={12} aria-hidden="true" />
    </summary>
    <div className="execution-assistant__popup execution-assistant__scope-popup" aria-label="引用范围">
      <header>
        <strong>{name.replace(/\.html?$/i, '')}</strong>
        {path && path !== name && !/\.html?$/i.test(path) && <small>{path}</small>}
        <span>已引用：{location ?? label}</span>
        {liveStatus && <small>{liveStatus}</small>}
      </header>
      {options.map(option => <button key={option.id} type="button" disabled={disabled || !option.available} onClick={() => {
        if (details.current) details.current.open = false
        onSelect(option.id)
      }}>{option.label}</button>)}
    </div>
  </details>
}
