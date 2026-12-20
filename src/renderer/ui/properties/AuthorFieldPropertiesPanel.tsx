import { ImageIcon, Layers3, Type } from 'lucide-react'
import { useEffect, useEffectEvent, useId, useState } from 'react'
import type { programJsxValues } from '../../../core/course/programJsxText'
import type { ComponentAuthorField } from '../../../shared/contracts/component-platform/runtime'
import { equalComponentValue } from '../../../shared/componentValue'
import { programValueLocations } from '../../../shared/html/programDataContext'
import type { matchingWorkbookCells, workbookCellContext } from '../../course/programCellReadings'
import { OfficeSession, originalWorkbookTarget } from '../workspaces/EmbeddedOfficeEditor'
import { writeProgramValue } from '../../../shared/html/programDataRows'
import { TrialFigureProperties, type TrialFigureContext } from './TrialFigureProperties'
import { BufferedInput, PropertyDraftBoundary, PropertyDraftFieldBoundary } from './PropertyControls'
import { LessonPathProperties, type LessonPathContext } from './LessonPathProperties'
import { ColorInput } from '../ColorInput'
import { useRuntimeAuthorSpots } from '../../composition/runtime/runtimeLightEditCommands'
import { selectionMatchesSpot, type CourseInteractionSelection } from '../../documents/interactionSelection'

export interface AuthorFieldPropertiesContext {
  readonly kind: 'author-field'
  readonly draftBindingKey: string
  readonly fieldKind: 'text' | 'image' | 'graphic'
  readonly label: string
  readonly ownerName: string
  readonly disabledReason: string | null
  readonly trialFigure?: TrialFigureContext
  readonly lessonPath?: LessonPathContext
  readonly program?: { html: string; field: ComponentAuthorField; modules?: { path: string; text: string }[]
    original?: { version: string; contains(path: string): boolean; find(): ReturnType<typeof programJsxValues>
      change(file: { path: string; text: string }, source: string): Promise<void> }
    workbook?: { documentId: string; selection: Extract<CourseInteractionSelection, { kind: 'author-field' }>
      find(text: string): ReturnType<typeof matchingWorkbookCells>
      context(assetId: string, version: string): Promise<ReturnType<typeof workbookCellContext> | undefined> }
    change(html: string, path?: string): Promise<void>; onStale(): void }
  readonly readout?: { allStates: boolean; change(allStates: boolean): void }
  readonly fill?: { documentId: string; selection: Extract<CourseInteractionSelection, { kind: 'author-field' }>
    change(color: string): Promise<void>; onStale(): void }
  readonly textChoice?: { source: string; local?: string; presentation?: { caption: string; label: string }
    unplaced?: { key: string; local: string }[]
    applied: boolean; choose(local: boolean, key?: string): void }
  readonly commands: { edit(): void; selectOwner(): void }
}

type Program = NonNullable<AuthorFieldPropertiesContext['program']>

type Workbook = NonNullable<Program['workbook']>

function WorkbookMatches({ documentId, selection, find, context }: Workbook) {
  // A remount can regenerate transient author keys. The same visible address
  // may suggest values to look up, never a binding or a target for a write.
  const spots = useRuntimeAuthorSpots(documentId, selection.instanceId)
  const visible = spots.filter(spot => spot.kind === 'text' && spot.bindingStatus === 'bound')
  const original = visible.find(spot => selectionMatchesSpot(selection, spot))
  const { binding, scope } = selection.field
  const atAddress = !original && binding ? visible.filter(spot => spot.binding
    && equalComponentValue(spot.scope ?? {}, scope ?? {})
    && equalComponentValue(spot.binding.path, binding.path)
    && (spot.binding.textIndex ?? 0) === (binding.textIndex ?? 0)) : []
  const live = original ?? (atAddress.length === 1 ? atAddress[0] : undefined)
  const caption = live?.displayText ?? live?.initialValue
  const cells = typeof caption === 'string' && caption.trim() ? find(caption) : []
  const prefix = useId()
  const books = new Map<string, string>()
  if (cells.length > 1 && window.desktopAPI?.embeddedWorkbook) {
    for (const { assetId, version } of cells) if (version) books.set(assetId, version)
  }
  const sources = JSON.stringify([documentId, ...books])
  const [hints, setHints] = useState<{ sources: string; values: Map<string, ReturnType<typeof workbookCellContext>> }>()
  const load = useEffectEvent(async (active: () => boolean) => {
    const values = new Map<string, ReturnType<typeof workbookCellContext>>()
    for (const [id, version] of books) {
      const lookup = await context(id, version).catch(() => undefined)
      if (!active()) return
      if (lookup) values.set(id, lookup)
    }
    if (values.size) setHints({ sources, values })
  })
  useEffect(() => {
    let active = true
    void load(() => active)
    return () => { active = false }
  }, [sources])
  const [book, openBook] = useState<ReturnType<typeof originalWorkbookTarget>>()
  const [issue, report] = useState('')
  return <>
    {!!cells.length && window.desktopAPI?.embeddedWorkbook && <>
      <p className="property-hint">原表同值仅供查找，请核对行列后修改。</p>
      <div style={{ maxHeight: '12rem', overflow: 'auto' }}>
        {cells.map(({ assetId, current, address, value }, i) => {
          const hint = hints?.sources === sources ? hints.values.get(assetId)?.(current) : undefined
          return <div key={assetId + ':' + address}>
            <button type="button" className="secondary-button" aria-describedby={hint ? prefix + i : undefined}
              onClick={() => {
                try { report(''); openBook(originalWorkbookTarget({ assetId, ...current })) }
                catch (error) { report(error instanceof Error ? error.message : String(error)) }
              }}>编辑原表 · {address}（{String(value)}）</button>
            {books.has(assetId) && <div id={prefix + i} className="property-hint" title={hint}
              style={{ margin: '1px 0 9px', height: '1.6em', whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{hint}</div>}
          </div>
        })}
      </div>
      {issue && <p role="alert">{issue}</p>}
    </>}
    {book && <OfficeSession target={book} close={() => openBook(undefined)} />}
  </>
}

function ProgramValues({ program }: { program: Program }) {
  const { html, field, modules = [], workbook, original } = program
  const search = () => [{ path: '', text: html }, ...modules].flatMap(file =>
    programValueLocations(file.text, field, file.path).map(location => ({ ...location, file })))
  // The selected field supplies a source hint once. Rebuilding the project
  // must not retarget an old input to the next value at the same address.
  const [source] = useState(() => ({ version: original?.version, hits: original?.find() }))
  const [lookup, setLookup] = useState<{ html: string; locations: ReturnType<typeof search> }>()
  // The old caption may disappear or match a different record after the edit.
  // Never run that search again until the person asks.
  const changed = lookup && (lookup.html !== html || lookup.locations.some(({ file }) =>
    file.path && !modules.some(m => m.path === file.path && m.text === file.text)))
  const originals = source.version === original?.version ? source.hits ?? [] : []
  const locations = !changed && lookup ? lookup.locations : []
  return <>
    {workbook && <WorkbookMatches {...workbook} />}
    {originals.length > 0 && <p className="property-hint">原件中的引用候选。请核对表达式，修改会影响所有使用该值的位置。</p>}
    {original && originals.map(({ file, label, via, value, start, end }) =>
      <PropertyDraftFieldBoundary key={file.path + ':' + start}
        fieldKey={['original', original.version, file.path, String(start), label]}>
        <small>{file.path} · {via} 引用</small>
        <BufferedInput label={label} value={value} type={typeof value === 'number' ? 'number' : 'text'}
          preserveWhitespace={typeof value === 'string'}
          onCommit={next => original.change(file, writeProgramValue(file.text, { start, end },
            typeof value === 'number' ? Number(next) : next))} />
      </PropertyDraftFieldBoundary>)}
    <button type="button" className="secondary-button" aria-expanded={!!lookup}
      onClick={() => setLookup(lookup ? undefined : { html, locations: search() })}>
      {lookup ? '收起源码数据' : originals.length ? '查找运行页的同值数据' : '查找同值的源码数据'}
    </button>
    {changed ? <p className="property-hint" role="status">源码已更新。请试运行核对结果，继续修改时重新点选画面。</p>
      : lookup && <p className="property-hint">{locations.length
      ? '同值不一定是来源。请核对记录，再改对应的值。修改会影响程序，请试运行确认。'
      : '未找到相同值的数据项。程序计算出的结果可在「页序」核对原始数据。'}</p>}
    {locations.map(location => <PropertyDraftFieldBoundary key={location.file.path + ':' + location.start}
      fieldKey={[location.file.path || 'html', String(location.start), location.label]}>
      {location.file.path && <small>{location.file.path}
        {original && !original.contains(location.file.path) && '（仅改运行副本，不写入原件）'}
      </small>}
      <code style={{ display: 'block', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
        {location.before}<mark>{location.file.text.slice(location.start, location.end)}</mark>{location.after}
      </code>
      <BufferedInput label={location.label} value={location.value}
        type={typeof location.value === 'number' ? 'number' : 'text'} preserveWhitespace={typeof location.value === 'string'}
        onCommit={next => program.change(writeProgramValue(location.file.text, location,
          typeof location.value === 'number' ? Number(next) : next), location.file.path || undefined)} />
    </PropertyDraftFieldBoundary>)}
  </>
}

/** This is the selected field's inspector; parent layout requires an explicit selection. */
function ShapeFill({ documentId, selection, change }: NonNullable<AuthorFieldPropertiesContext['fill']>) {
  // The painted field can be republished after the edit or history transaction returns.
  const spots = useRuntimeAuthorSpots(documentId, selection.instanceId)
  const value = spots.find(spot => selectionMatchesSpot(selection, spot) && spot.bindingStatus === 'bound')?.textStyle?.fill
  return value ? <ColorInput id="svg-fill" label="填充颜色" value={value} onChange={change} /> : null
}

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
      {context.fill && <PropertyDraftBoundary bindingKey={context.draftBindingKey} onStale={context.fill.onStale}>
        <ShapeFill {...context.fill} />
      </PropertyDraftBoundary>}
      {choice && <>
        <p className="property-hint">源码文字 · {choice.source}</p>
        {choice.unplaced ? choice.unplaced.map(({ key, local }) => <div key={key}>
          <p className="property-hint">待恢复的手改 · {local}</p>
          <button type="button" className="secondary-button" disabled={Boolean(context.disabledReason)}
            onClick={() => choice.choose(true, key)}>在此处恢复手改</button>
        </div>) : choice.presentation ? <>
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
      {context.program && <PropertyDraftBoundary bindingKey={context.draftBindingKey} onStale={context.program.onStale}>
        <ProgramValues key={JSON.stringify([context.draftBindingKey, context.program.field.binding?.baseline])} program={context.program} />
      </PropertyDraftBoundary>}
      <button type="button" className="secondary-button" onClick={context.commands.selectOwner}><Layers3 size={14} />选择整体：{context.ownerName}</button>
      {context.disabledReason && <p className="property-hint" role="status">{context.disabledReason}</p>}
    </section>
  </div>
}
