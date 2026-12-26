import type { InputHTMLAttributes } from 'react'
import { decimal } from './useGlxInspectorDrafts'

type Rect = { x: number; y: number; w: number; h: number }

// Native number inputs hide partial values like "-". A stable text input also
// keeps the selection intact when replacing an entire value on first focus.
export function NumberInput({ defaultValue, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const numeric = decimal.test(String(defaultValue)) ? Number(defaultValue) : undefined
  return <input {...props} defaultValue={defaultValue} inputMode="decimal" role="spinbutton" type="text"
    aria-valuenow={numeric} aria-valuemin={props.min === undefined ? undefined : Number(props.min)} />
}

export function RectFields({ rect, label, draft }: { rect: Rect; label: string; draft?: FormData }) {
  return <div className="glx-inspector__rect">
    {([['x', 'X'], ['y', 'Y'], ['w', '宽'], ['h', '高']] as const).map(([key, name]) => {
      const value = String(draft?.get(key) ?? rect[key])
      // Fractional zoom produces long coordinates. FormData and the editing
      // cursor always use the original digits, even when another axis changes.
      const compact = value === String(rect[key]) && value.length > 8 && value.includes('.')
      return <label key={key}>{name}<span data-approx={compact ? '≈' + Number(rect[key].toFixed(2)) : undefined}>
        <NumberInput name={key} required aria-label={label + name} defaultValue={value} title={compact ? value : undefined} />
      </span></label>
    })}
  </div>
}
