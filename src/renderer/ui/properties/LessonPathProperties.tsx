import { useMemo, useState } from 'react'
import type { ComponentAuthorField } from '../../../shared/contracts/component-platform/runtime'
import { lessonButtons } from '../../../core/course/lessonButtons'
import { lessonConditions } from '../../../core/course/lessonConditions'
import { SelectField } from './PropertyControls'

export interface LessonPathContext {
  html: string
  field?: ComponentAuthorField
  recorded: boolean
  independent: boolean
  current: string
  followCards: boolean
  pages: { id: string; name: string }[]
  change(value: string | boolean): Promise<void>
}

function ButtonTarget({ button, context, apply }: {
  button: ReturnType<typeof lessonButtons>[number]
  context: LessonPathContext
  apply(value: string): void
}) {
  const [to, setTo] = useState(button.to)
  const [label, setLabel] = useState(button.label)
  const { pages, current } = context
  const index = pages.findIndex(page => page.id === current)
  const nearby = (delta: number) => pages[index + delta]?.name ?? '已到边界'
  return <div style={{ display: 'grid', gap: 8 }}>
    {button.canRename && <div className="form-field"><label>按钮文字</label>
      <input className="form-input" aria-label="按钮文字" value={label} onChange={e => setLabel(e.target.value)} /></div>}
    <SelectField label="按钮去向" value={to} onChange={setTo} options={[
      ...context.independent ? [{ label: '下一步', value: 'next' }, { label: '上一步', value: 'prev' }] : [
        { label: '下一张 → ' + nearby(1), value: 'next' }, { label: '上一张 → ' + nearby(-1), value: 'prev' },
        { label: '返回刚才来访的页面', value: 'glx:return' }],
      ...pages.map(page => ({ label: '固定到 ' + page.name, value: '#' + page.id })),
    ]} />
    <button type="button" className="secondary-button" disabled={button.to === to && button.label === label || button.canRename && !label.trim()}
      onClick={() => apply(button.change(to, label))}>应用到这个按钮</button>
    <p className="property-hint">{context.independent ? '上一步、下一步先走页内步骤，再按卡片顺序翻页。固定目标始终指向同一页。' : to === 'glx:return' ? '返回上次实际停留的页面。刚开始或重来后还没有来源。' : '上一张、下一张随卡片移动。固定目标始终指向同一页。'}到达前仍会检查作品的条件。</p>
  </div>
}

export function LessonPathProperties({ context }: { context: LessonPathContext }) {
  const { html, field, current, pages, followCards } = context
  const [busy, setBusy] = useState(false)
  const [chosen, choose] = useState<number>()
  const buttons = useMemo(() => lessonButtons(html, context.independent ? null : current, field), [html, current, field, context.independent])
  const ids = JSON.stringify(pages.map(p => p.id))
  const rules = useMemo(() => context.independent ? [] : lessonConditions(html, JSON.parse(ids)), [html, ids, context.independent])
  const selected = buttons.find(b => b.selected)
  if (context.independent && !selected) return null
  const button = selected ?? buttons.find(b => b.start === chosen)
  const caption = (to: string) => to === 'next' ? '下一张' : to === 'prev' ? '上一张' : to === 'glx:return' ? '返回来源' : pages.find(p => '#' + p.id === to)?.name ?? '目标已移除'
  const apply = (value: string | boolean) => {
    setBusy(true)
    void context.change(value).then(() => choose(undefined), () => {}).finally(() => setBusy(false))
  }
  return <section className="property-section" data-testid="lesson-path">
    <h3 className="property-title">教学路径</h3>
    <fieldset disabled={busy} style={{ display: 'grid', minWidth: 0, border: 0, margin: 0, padding: 0, gap: 10 }}>
      {!selected && buttons.length > 0 && <SelectField label="本页按钮" value={button ? String(button.start) : ''}
        onChange={value => choose(value ? Number(value) : undefined)} options={[{ value: '', label: '点选画面中的按钮或在此选择' },
          ...buttons.map((b, i) => ({ value: String(b.start), label: (i + 1) + ' · ' + (b.label || '图形按钮') + ' → ' + caption(b.to) }))]} />}
      {button && <ButtonTarget key={JSON.stringify([button.start, button.to, button.label])} button={context.recorded ? { ...button, canRename: false } : button} context={context} apply={apply} />}
      {button && context.recorded && <p className="property-hint">此处已有局部编辑。双击画面中的文字改名，保留它的位置和样式。</p>}
      {!context.independent && <><label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="checkbox" checked={followCards} onChange={e => apply(e.target.checked)} />按卡片顺序授课
      </label>
      <p className="property-hint">{followCards ? '方向键和可同步的完整目录跟随卡片。' : '方向键沿原演示顺序走。'}固定跳转、重来和页内互动保持原意。</p>
      <strong>进入本页前</strong>
      {rules.filter(rule => rule.choices.includes(current)).map(rule =>
        <label key={rule.detail} title={rule.detail} style={{ display: 'flex', alignItems: 'start', gap: 6, lineHeight: 1.6 }}>
          <input type="checkbox" aria-label={rule.label} checked={rule.targets.includes(current)} disabled={!!rule.readonlyReason || current === rule.required}
            onChange={e => apply(rule.change(e.target.checked ? [...rule.targets, current] : rule.targets.filter(id => id !== current)))} />
          <span>{rule.label}{rule.readonlyReason || (current === rule.required && '（保留检查）')}</span>
        </label>)}
      <p className="property-hint">{rules.some(rule => rule.choices.includes(current))
        ? '取消勾选只允许提前看本页，不算完成。后续页仍可能要求补做。' : '本页没有可单独调整的前置检查。'}其他判断和补做提示由原作品执行。</p>
      </>}
    </fieldset>
  </section>
}
