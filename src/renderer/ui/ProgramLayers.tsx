import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ImageIcon, Lock, MousePointer2, Pencil, Search, Settings2, Type } from 'lucide-react'
import { componentIsLocked } from '../../shared/contracts/component-platform/project'
import { authorInlineGraphic } from '../../shared/html/inlineGraphic'
import { authorSpotEditCapabilities } from '../componentPlatform/surfaces/slide/authorSpots'
import { readRuntimeAuthorSpots, useRuntimeAuthorSpots } from '../composition/runtime/runtimeLightEditCommands'
import { scrollToProgramSpot } from '../course/programLocations'
import { authorFieldIdentity, interactionSelectionIdentity } from '../documents/interactionSelection'
import { requestAuthorFieldAction } from '../editing/commands/objectContextMenu'
import { useEditorStore } from '../store/editorStore'
import { filterProgramLayers, programLayerTree, type ProgramLayerField } from './programLayerTree'
import { useProEditorRailState } from './proEditorRailController'
import './ProgramLayers.css'

/** Program content shares the canvas selection. A region or control groups fields for discovery only. */
export function ProgramLayers({ itemId, nested }: {
  itemId: string
  nested?: { name: string; defaultExpanded: boolean }
}) {
  const view = useEditorStore(state => state.courseView)
  const editing = useEditorStore(state => state.canvasMode === 'edit')
  const { activePanel } = useProEditorRailState()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState(nested?.defaultExpanded ?? true)
  const selectedButton = useRef<HTMLButtonElement>(null)
  const { activeDocumentId, editingProject, interactionSelection } = view
  const selectedId = interactionSelection?.kind === 'author-field' && interactionSelection.instanceId === itemId
    ? interactionSelectionIdentity(interactionSelection) : ''
  const selectedIds = interactionSelection?.kind === 'author-fields' && interactionSelection.instanceId === itemId
    ? new Set(interactionSelection.fields.map(field => authorFieldIdentity(itemId, field))) : undefined
  const resources = view.views.find(entry => entry.documentId === activeDocumentId)?.model.resources
  const spots = useRuntimeAuthorSpots(activeDocumentId, itemId)
  const { tree, count } = useMemo(() => {
    const fields = editingProject && resources ? spots.filter(spot =>
      // A hidden branch may still expose a static source span. There is no
      // painted target to select. Keep genuinely visible decorative fields.
      (spot.readingState !== 'hidden' || spot.authorKey) && authorSpotEditCapabilities(editingProject, spot, resources).content) : []
    return { tree: programLayerTree(fields), count: fields.length }
  }, [spots, editingProject, resources])
  const regions = filterProgramLayers(tree, query)
  const locked = Boolean(editingProject && componentIsLocked(editingProject, itemId))
  const selectedVisible = Boolean(selectedId && regions.some(region =>
    region.blocks.some(block => block.fields.some(field => field.id === selectedId))))

  // A new canvas selection can fall outside the current search. A search the
  // user starts after selecting a field must still be free to hide that field.
  useLayoutEffect(() => {
    if (!selectedId) return
    setExpanded(true)
    if (!selectedButton.current) setQuery('')
  }, [selectedId, activePanel])
  useLayoutEffect(() => {
    selectedButton.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [selectedId, selectedVisible, activePanel, expanded])

  function select(field: ProgramLayerField) {
    const state = useEditorStore.getState()
    void state.navigateCourseView(documentId => {
      const current = readRuntimeAuthorSpots(documentId, itemId).find(spot =>
        spot.mountGeneration === field.spot.mountGeneration && authorFieldIdentity(itemId, spot) === field.id)
      if (!current) throw new Error('画面已更新，请重新选择这处内容。')
      state.courseBridge.selectAuthorSpot(documentId, current)
      scrollToProgramSpot(documentId, current)
    })
  }

  function edit(field: ProgramLayerField) {
    const state = useEditorStore.getState()
    if (!activeDocumentId || !view.snapshot || !requestAuthorFieldAction({
      documentId: activeDocumentId, epoch: view.snapshot.epoch, selectionIdentity: field.id,
      action: field.spot.kind === 'image' ? 'replace-image' : 'edit',
    })) state.setError('当前画面无法定位这处内容，请重新选择。')
    else setQuery('')
  }

  function renderField(field: ProgramLayerField, control?: string) {
    const isImage = field.spot.kind === 'image'
    const Icon = isImage ? ImageIcon : control ? MousePointer2 : Type
    const selected = selectedId === field.id || Boolean(selectedIds?.has(field.id))
    const action = isImage ? '替换图片' : '编辑文字'
    return <div key={field.id} className={'program-layer-row' + (selected ? ' is-selected' : '')}>
      <button type="button" className="program-layer-field" aria-label={field.label} aria-pressed={selected}
        ref={selectedId === field.id ? selectedButton : undefined} onClick={() => select(field)}
        title={control ? control + ' · ' + field.label : field.label}>
        <Icon size={14} aria-hidden="true" />
        <span>{field.label}</span>
      </button>
      {selectedId === field.id && <>
        {!authorInlineGraphic(field.spot) && <button type="button" className="icon-button" disabled={locked || !editing} aria-label={action}
          title={locked ? '程序已锁定' : !editing ? '请切回编辑模式' : action} onClick={() => edit(field)}>
          {locked ? <Lock size={14} /> : <Pencil size={14} />}
        </button>}
        <button type="button" className="icon-button" title="查看属性" aria-label="查看属性"
          onClick={() => useEditorStore.getState().setActiveTab('properties')}><Settings2 size={14} /></button>
      </>}
    </div>
  }

  if (nested && !count) return null
  const label = nested ? `“${nested.name}”的内部内容` : '程序内容'
  const content = expanded && <>
    <div className="program-layers-search">
      <label className="add-search"><Search size={15} aria-hidden="true" />
        <input type="search" aria-label={`搜索${label}`} placeholder={nested ? '搜索内部内容' : '搜索当前画面'} value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
      </label>
    </div>
    {regions.map(region => <section key={region.key} className="program-layer-region" aria-label={region.title}>
      <h3 className="nodes-layer-group__title" title={region.title}>{region.title}</h3>
      {region.blocks.map(block => (block.control || block.text) && block.fields.length > 1
        ? <div key={block.key} role="group" aria-label={block.control || block.text} className="program-layer-control">
            <div title={block.control || `${block.text}（在画布上拖动整块，双击改一处）`}>
              {block.control ? <MousePointer2 size={14} aria-hidden="true" /> : <Type size={14} aria-hidden="true" />}
              <span>{block.control || block.text}</span>
              {block.control && block.fields.some(({ spot }) => spot.readingState === 'selected') &&
                <small className="program-layer-live-choice">试运行已选</small>}
            </div>
            {block.fields.map(field => renderField(field))}
          </div>
        : renderField(block.fields[0], block.control))}
    </section>)}
    {!regions.length && <p className="property-hint" role="status">{tree.length
      ? '当前画面没有匹配的内容。' : '当前画面没有可单独编辑的文字或图片。'}</p>}
  </>
  return <section className={nested ? 'program-layers program-layers--nested' : 'program-layers'}
    aria-label={label} data-testid="program-layers">
    {nested && <button type="button" className="program-layers-toggle" aria-expanded={expanded}
      aria-label={label} onClick={() => setExpanded(value => !value)}>
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      内部内容（{count}）
    </button>}
    {content}
  </section>
}
