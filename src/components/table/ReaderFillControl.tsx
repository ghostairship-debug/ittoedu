export function ReaderFillControl({ enabled, available, onChange }: {
  enabled: boolean
  available: boolean
  onChange(enabled: boolean): void
}) {
  return <div>
    <label><input type="checkbox" checked={enabled} disabled={!enabled && !available}
      onChange={event => onChange(event.target.checked)} />允许读者填写此格</label>
    <p className="property-hint">{available ? '网页中可填写，刷新后清空，不回写工程。'
      : enabled ? '此格已暂停填写。恢复为空白正文格后可再次填写。' : '请选择试算范围外的空白正文格。'}</p>
  </div>
}
