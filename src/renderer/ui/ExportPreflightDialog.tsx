import { AlertCircle, AlertTriangle, CheckCircle2, FileJson } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { FitRow } from './FitRow'
import type {
  ComponentDeliveryReport,
  ComponentDeliveryFinding,
} from '../export/componentPlatform/delivery'

interface ExportPreflightDialogProps {
  report: ComponentDeliveryReport | null
  onCancel(): void
  onContinue(): void
  onLocate(item: ComponentDeliveryFinding): void
  onSaveReport(): void
}

const targetLabels: Record<ComponentDeliveryReport['target'], string> = {
  'single-html': '单 HTML',
  'web-package': '网页包',
  pdf: 'PDF',
  pptx: 'PPTX',
  docx: 'DOCX',
}

const severityLabels = {
  error: '错误',
  warning: '警告',
  info: '说明',
}

function SeverityIcon({ severity }: Pick<ComponentDeliveryFinding, 'severity'>) {
  if (severity === 'error') return <AlertCircle size={16} />
  if (severity === 'warning') return <AlertTriangle size={16} />
  return <CheckCircle2 size={16} />
}

export function ExportPreflightDialog({
  report,
  onCancel,
  onContinue,
  onLocate,
  onSaveReport,
}: ExportPreflightDialogProps) {
  const primaryRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!report) return
    primaryRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onCancel, report])

  if (!report) return null
  const { summary } = report

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <section
        className="modal modal--preflight"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="export-preflight-title"
        aria-describedby="export-preflight-summary"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="export-preflight__header">
          <div className={summary.canExport ? 'modal__icon modal__icon--success' : 'modal__icon'}>
            {summary.canExport
              ? <CheckCircle2 size={23} />
              : <AlertTriangle size={23} />}
          </div>
          <div>
            <h2 className="modal__title" id="export-preflight-title">
              {targetLabels[report.target]} 导出预检
            </h2>
            <p className="modal__message" id="export-preflight-summary">
              {summary.error} 个错误、{summary.warning} 个警告、{summary.info} 条说明。
              {summary.canExport
                ? '请核对以下差异。继续导出将使用本次预检的版本。若要包含之后的修改，请取消并重新导出。'
                : '错误会造成缺失、裁切或离线失败，必须先修复。'}
            </p>
          </div>
        </header>
        <div className="export-preflight__list" aria-label="导出预检问题">
          {report.items.map((item, index) => {
            const locatable = Boolean(item.surfaceId || item.instanceId || item.path?.length)
            return (
              <article
                className={`export-preflight__item is-${item.severity}`}
                key={`${item.code}:${item.surfaceId ?? ''}:${item.instanceId ?? ''}:${index}`}
              >
                <SeverityIcon severity={item.severity} />
                <div>
                  <strong>{severityLabels[item.severity]}</strong>
                  <span>{item.message}</span>
                  <small>{item.code}</small>
                </div>
                {locatable ? (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => onLocate(item)}
                  >
                    定位
                  </button>
                ) : null}
              </article>
            )
          })}
        </div>
        <FitRow className="modal__actions modal__actions--three">
          <button type="button" className="secondary-button" onClick={onCancel}>
            返回编辑
          </button>
          <button type="button" className="secondary-button" onClick={onSaveReport}>
            <FileJson size={14} />保存报告
          </button>
          {summary.canExport ? (
            <button
              ref={primaryRef}
              type="button"
              className="primary-button"
              onClick={onContinue}
            >
              继续导出
            </button>
          ) : (
            <button
              ref={primaryRef}
              type="button"
              className="primary-button"
              onClick={onCancel}
            >
              去修复
            </button>
          )}
        </FitRow>
      </section>
    </div>
  )
}
