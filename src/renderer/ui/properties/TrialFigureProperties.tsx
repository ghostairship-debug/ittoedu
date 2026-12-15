import { useEffect, useState } from 'react'
import { readGlxTrialOrigin, type GlxTrialFigure, type GlxTrialFigurePatch } from '../../documentFiles/html/glxTrialFigure'
import { ColorInput } from '../ColorInput'
import { PropertyDraftFieldBoundary } from './PropertyControls'

export interface TrialFigureContext extends GlxTrialFigure {
  workspace?: string | null
  onStale(): void
  change(patch: GlxTrialFigurePatch): Promise<void>
}

export function TrialFigureProperties({ trial }: { trial: TrialFigureContext }) {
  const [origin, setOrigin] = useState<string>()
  useEffect(() => {
    let current = true
    setOrigin(undefined)
    void readGlxTrialOrigin(trial.workspace, trial.id).then(label => {
      if (current) setOrigin(label)
    }).catch(() => { /* The saved range remains available outside the original workspace. */ })
    return () => { current = false }
  }, [trial.workspace, trial.id])
  const setValue = (value: number) => { void trial.change({ value }).catch(() => { /* Reported by the binding. */ }) }
  return <section className="property-section" data-testid="glx-trial-properties">
    <h3 className="property-title">Excel 试算</h3>
    <p className="property-hint" data-testid="glx-trial-source">{origin || trial.source}</p>
    <label className="form-field">{trial.label === trial.input ? '试算输入' : trial.label} · {trial.input}
      <select className="form-input" aria-label={'试算输入 ' + trial.input} value={trial.value}
        onChange={event => setValue(Number(event.target.value))}>
        {Array.from({ length: trial.maximum - trial.minimum + 1 }, (_, i) => trial.minimum + i)
          .map(value => <option value={value} key={value}>{value}</option>)}
      </select>
    </label>
    <button type="button" className="secondary-button" disabled={trial.value === trial.original}
      onClick={() => setValue(trial.original)}>恢复原值 {trial.original}</button>
    <p className="property-hint">此处设定读者打开时的数值，不改原工作簿。读者试算只在本次播放中生效。</p>
    <PropertyDraftFieldBoundary fieldKey={['trial', trial.id]}>
      <ColorInput id="glx-trial-color" label="柱条颜色" value={trial.color} onChange={color => trial.change({ color })} />
      <ColorInput id="glx-trial-accent" label="强调颜色" value={trial.accent} onChange={accent => trial.change({ accent })} />
    </PropertyDraftFieldBoundary>
  </section>
}
