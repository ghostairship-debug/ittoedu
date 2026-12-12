import { Monitor, Moon, Sun } from 'lucide-react'
import { useState } from 'react'
import { readAppearance, saveAppearance } from '../../ui/workbenchAppearance'

const options = [
  { value: 'system', text: '跟随系统', Icon: Monitor },
  { value: 'light', text: '浅色', Icon: Sun },
  { value: 'dark', text: '深色', Icon: Moon },
] as const

export function AppearancePicker() {
  const [appearance, setAppearance] = useState(() =>
    options.find(({ value }) => value === document.documentElement.dataset.appearance)?.value ?? readAppearance())
  return <div className="appearance-picker" role="group" aria-label="界面外观">
    {options.map(({ value, text, Icon }) =>
      <button type="button" key={value} aria-pressed={appearance === value} onClick={() => {
        setAppearance(value)
        saveAppearance(value)
      }}>
        <Icon size={15} aria-hidden="true" />{text}
      </button>)}
  </div>
}
