import { X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import './dismissibleError.css'

interface NoticeProps {
  message?: string | null
  className?: string
  onDismiss?(): void
  children?: ReactNode
  dismissLabel?: string
}

/** Closing a notice does not acknowledge a save, dismiss a recovery draft or retry an operation. */
export function DismissibleError({ message, ...props }: NoticeProps) {
  return message ? <Notice key={message} message={message} {...props} /> : null
}

function Notice({ message, className, onDismiss, children, dismissLabel = '关闭提示' }: NoticeProps & { message: string }) {
  const [hidden, setHidden] = useState(false)
  if (hidden) return null
  const raw = /^(?:\w*Error:|Error invoking remote method|[A-Z_]{3,}:|HTTP \d{3}\b|Failed to |Cannot read |Unexpected token)|\bat \S+ \(.+:\d+:\d+\)|^\s*\[?\s*\{/.test(message)
  return <div role="alert" className={['dismissible-error', className].filter(Boolean).join(' ')}>
    <div className="dismissible-error__body">
      {raw ? <>这次操作未完成。请重试，或展开查看详情。<details><summary>技术详情</summary>{message}</details></> : message}
      {children}
    </div>
    <button type="button" aria-label={dismissLabel} title={dismissLabel} className="dismissible-error__close"
      onMouseDown={event => event.preventDefault()}
      onClick={event => { event.stopPropagation(); setHidden(true); onDismiss?.() }}><X size={15} aria-hidden="true" /></button>
  </div>
}
