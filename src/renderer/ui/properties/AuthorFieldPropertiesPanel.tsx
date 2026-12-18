import { ImageIcon, Layers3, Type } from 'lucide-react'
import { TrialFigureProperties, type TrialFigureContext } from './TrialFigureProperties'
import { PropertyDraftBoundary } from './PropertyControls'
import { LessonPathProperties, type LessonPathContext } from './LessonPathProperties'

export interface AuthorFieldPropertiesContext {
  readonly kind: 'author-field'
  readonly draftBindingKey: string
  readonly fieldKind: 'text' | 'image' | 'graphic'
  readonly label: string
  readonly ownerName: string
  readonly disabledReason: string | null
  readonly trialFigure?: TrialFigureContext
  readonly lessonPath?: LessonPathContext
  readonly readout?: { allStates: boolean; change(allStates: boolean): void }
  readonly textChoice?: { source: string; local?: string; presentation?: { caption: string; label: string }
    applied: boolean; choose(local: boolean): void }
  readonly commands: { edit(): void; selectOwner(): void }
}

/** This is the selected field's inspector; parent layout requires an explicit selection. */
export function AuthorFieldPropertiesPanel({ context }: { context: AuthorFieldPropertiesContext }) {
  const Icon = context.fieldKind === 'text' ? Type : ImageIcon
  const choice = context.textChoice
  return <div className="properties-scroll" data-testid="properties-tab">
    {context.lessonPath && <LessonPathProperties key={context.draftBindingKey} context={context.lessonPath} />}
    {context.trialFigure && <PropertyDraftBoundary bindingKey={context.draftBindingKey} onStale={context.trialFigure.onStale}>
      <TrialFigureProperties trial={context.trialFigure} />
    </PropertyDraftBoundary>}
    <section className="property-section" data-testid="author-field-properties-context">
      <h3 className="property-title"><Icon size={14} />{context.label}</h3>
      {choice && <>
        <p className="property-hint">源码文字 · {choice.source}</p>
        {choice.presentation ? <>
          <p className="property-hint">此前文字 · {choice.presentation.caption}</p>
          <button type="button" className="secondary-button" disabled={Boolean(context.disabledReason)}
            onClick={() => choice.choose(false)}>在此处恢复{choice.presentation.label}</button>
        </> : <>
          {choice.source === choice.local
            ? <p className="property-hint">手改与源码文字相同。采用源码只移除文字覆盖，保留手调的位置和样式。</p>
            : <p className="property-hint">画布手改 · {choice.local}</p>}
          {!choice.applied && <button type="button" className="secondary-button" disabled={Boolean(context.disabledReason)}
            onClick={() => choice.choose(true)}>在此处恢复手改</button>}
          <button type="button" className="secondary-button" disabled={Boolean(context.disabledReason)}
            onClick={() => choice.choose(false)}>采用源码文字并移除手改</button>
        </>}
      </>}
      {context.readout && <>
        <label className="form-field">位置范围
          <select className="form-input" disabled={Boolean(context.disabledReason)} value={context.readout.allStates ? 'all' : 'current'}
            onChange={event => context.readout!.change(event.currentTarget.value === 'all')}>
            <option value="current">仅当前读数</option>
            <option value="all">此标签的全部状态</option>
          </select>
        </label>
        <p className="property-hint">{context.readout.allStates ? '共用此标签的画面会一起移动。' : '读数变化时保留位置，其余画面不跟随。'}双击只改开头的文字，数值和单位随原程序更新。</p>
      </>}
      {context.fieldKind === 'graphic' ? <p className="property-hint">在画布上拖动选中的图形，拖动选框的角点可缩放。切到「试运行」可操作图中的互动内容。</p>
        : <button type="button" className="secondary-button" disabled={Boolean(context.disabledReason)} onClick={context.commands.edit}>
        {context.fieldKind === 'image' ? '替换这张图片' : '在作品中编辑文字'}
      </button>}
      {!context.readout && context.fieldKind !== 'graphic' && <p className="property-hint">当前操作只影响这处内容。调整整体布局或删除整个组件，请先选择整体。</p>}
      <button type="button" className="secondary-button" onClick={context.commands.selectOwner}><Layers3 size={14} />选择整体：{context.ownerName}</button>
      {context.disabledReason && <p className="property-hint" role="status">{context.disabledReason}</p>}
    </section>
  </div>
}
