import { DismissibleError } from '../../ui/DismissibleError'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { DocumentSnapshot } from '../../../shared/workbench/document'
import type { HtmlPreviewLease } from '../../../shared/workbench/htmlPreview'
import { htmlColorDeclarations, type HtmlSourceNode, type HtmlSourceStyleRule } from '../../../shared/html/htmlSourceStructure'
import { ColorInput } from '../../ui/ColorInput'
import { htmlSourceEditCommandSchema, type HtmlSourceEditCommand } from '../../../shared/html/sourceEditCommands'
import { createHtmlGrapesProjection } from './htmlGrapesProjection'
import 'grapesjs/dist/css/grapes.min.css'
import { htmlNodePath, htmlTargetNode, type HtmlEditingTarget } from './htmlEditingTarget'
import type { HtmlTargetReport } from './htmlPreviewController'
import { HtmlSourceAnalysis } from './htmlSourceAnalysis'
import { ProgramStructureEditors, type ProgramSection } from '../../ui/ProgramStructureEditors'
import { inspectProgramStructure, type ProgramStructureEdit } from '../../../shared/html/programStructure'
import { currentScript, type OpenScript } from './commitHtmlSource'
import { commitProgramEdit, programModules } from './htmlProgramSources'
import { HtmlJsonDataEditor } from './HtmlJsonDataEditor'
import { HtmlCsvDataEditor } from './HtmlCsvDataEditor'

export interface HtmlStructureEditorProps {
  committed: DocumentSnapshot
  analysis: HtmlSourceAnalysis
  lease: HtmlPreviewLease
  pendingDraft?: boolean
  beforeSourceEdit?(): Promise<boolean>
  onScriptChange?(): void
  onOpenDocument?(path: string): Promise<void>
  loading?: boolean
  active?: boolean
  target?: HtmlEditingTarget | null
  onTargetChange?(target: HtmlEditingTarget, node: HtmlSourceNode, path: HtmlTargetReport['domPath'] | undefined): void
}

function SourcePalette({ rules, editable, apply }: {
  rules: HtmlSourceStyleRule[]; editable: boolean; apply(command: HtmlSourceEditCommand): Promise<void>
}) {
  const id = useId()
  const choices = useMemo(() => htmlColorDeclarations(rules), [rules])
  const [index, setIndex] = useState(0)
  const selected = choices[index] ?? choices[0]
  if (!selected) return null
  return <fieldset disabled={!editable}>
    <legend>原稿色板</legend>
    <div className="html-structure-editor__colors">
      {choices.map((item, i) => <button key={item.address.from} className="color-preset-swatch" type="button"
        aria-pressed={item === selected} style={{ backgroundColor: item.color }}
        title={item.scope + ' · ' + item.name + ' ' + item.color}
        aria-label={item.scope + ' · ' + item.name + ' ' + item.color}
        onClick={() => setIndex(i)} />)}
    </div>
    <p>{selected.scope}</p>
    <ColorInput key={selected.address.from} id={id + selected.address.from}
      label={selected.name} value={selected.color}
      onChange={color => apply({ type: 'swatch', target: selected.address, color })} />
    <small>修改此处声明会重载预览。使用该变量的样式随之更新。</small>
  </fieldset>
}

function nodeLabel(node: HtmlSourceNode): string {
  if (node.kind === 'text') return node.value?.trim().slice(0, 60) ?? '文字'
  return `${node.name}${node.attributes.id ? `#${node.attributes.id}` : ''}${node.attributes.class ? `.${node.attributes.class.trim().replace(/\s+/g, '.')}` : ''}`
}

/** Controls are projections of the committed source. Every application returns to its existing Main transaction. */
export function HtmlStructureEditor({ committed, lease, analysis, pendingDraft = false, beforeSourceEdit, loading = false,
  active = true, target, onTargetChange, onScriptChange, onOpenDocument }: HtmlStructureEditorProps) {
  const displayedAnalysis = useRef(analysis)
  if (active) displayedAnalysis.current = analysis
  const source = displayedAnalysis.current.source
  const structure = displayedAnalysis.current.structure
  const nodes = displayedAnalysis.current.nodes
  const [tab, setTab] = useState<'structure' | 'styles' | 'data'>('structure')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const selectedKey = htmlTargetNode(target, nodes, committed.revision)?.key ?? ''
  useEffect(() => {
    if (!active || !selectedKey) return
    const ancestors: string[] = []
    const find = (children: readonly HtmlSourceNode[]): boolean => {
      for (const node of children) {
        if (node.key === selectedKey) return true
        if (find(node.children)) { ancestors.push(node.key); return true }
      }
      return false
    }
    find(structure.roots)
    setExpanded(previous => ancestors.every(key => previous.has(key)) ? previous : new Set([...previous, ...ancestors]))
  }, [active, selectedKey, structure])
  const [ruleIndex, setRuleIndex] = useState(0)
  const [dataIndex, setDataIndex] = useState(0)
  const [value, setValue] = useState('')
  const [property, setProperty] = useState('')
  const [propertyValue, setPropertyValue] = useState('')
  const [attribute, setAttribute] = useState('class')
  const [attributeValue, setAttributeValue] = useState('')
  const [parentKey, setParentKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState<string | null>(null)
  const grapesContainer = useRef<HTMLDivElement>(null)
  const grapes = useRef<ReturnType<typeof createHtmlGrapesProjection> | null>(null)
  const commit = useRef<(command: HtmlSourceEditCommand) => Promise<void>>(async () => {})
  const currentSelection = useRef({ active, onTargetChange, nodes, structure, revision: committed.revision })
  currentSelection.current = { active, onTargetChange, nodes, structure, revision: committed.revision }
  const selectNode = (key: string) => {
    const current = currentSelection.current
    if (!current.active) return
    const node = current.nodes.find(node => node.key === key)
    if (!node) return
    current.onTargetChange?.({ revision: current.revision, ...(node.address ? { source: node.address } : {}),
      ...(node.attributes['data-cw-author-key'] ? { authorKey: node.attributes['data-cw-author-key'] } : {}) }, node, htmlNodePath(current.structure.roots, key))
    setIssue(null)
  }
  const selected = nodes.find(node => node.key === selectedKey)
  const parent = nodes.find(node => node.children.some(child => child.key === selectedKey))
  const rule = structure.rules[ruleIndex], data = structure.data[dataIndex]
  const hasCsv = structure.data.some(item => item.csv || item.plain)
  const editable = active && !pendingDraft && !busy && !loading && !committed.humanEditingBlocked
  useEffect(() => { setIssue(null) }, [committed.documentId, committed.epoch, committed.revision])
  useEffect(() => {
    if (tab === 'structure') setValue(selected?.value ?? '')
    setAttributeValue(selected?.attributes[attribute] ?? ''); setParentKey(parent?.key ?? '')
  }, [tab, selectedKey, source, attribute])

  const apply = async (command: HtmlSourceEditCommand) => {
    if (!editable) return
    if (command.type === 'style' && command.target.kind === 'element' && selected && grapes.current) {
      if (grapes.current.style(selected.key, command.patch)) return
    }
    if (command.type === 'move' && grapes.current) {
      const destination = nodes.find(node => node.address?.from === command.parent.from)
      const target = nodes.find(node => node.address?.from === command.target.from)
      if (destination && target && grapes.current.move(target.key, destination.key, command.index)) return
    }
    await commit.current(command)
  }
  commit.current = async (command: HtmlSourceEditCommand) => {
    if (!editable) return
    setBusy(true); setIssue(null)
    try {
      if (beforeSourceEdit && !await beforeSourceEdit()) {
        setIssue('这次结构修改尚未应用：文字原稿暂未保全，可重试保全后继续。')
        return
      }
      const checked = htmlSourceEditCommandSchema.parse(command)
      const result = await window.desktopAPI.workspaceFiles!({ type: 'html-preview.edit-source',
        operationId: crypto.randomUUID(), documentId: committed.documentId, epoch: committed.epoch,
        baseRevision: committed.revision, bindingVersion: lease.bindingVersion, leaseId: lease.leaseId,
        loadId: lease.loadId, command: checked })
      if (result.status === 'rejected') setIssue(result.message ?? '源码已变化，请重新选择。')
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (!grapesContainer.current) return
    const projection = createHtmlGrapesProjection(grapesContainer.current, { commit: command => commit.current(command), select: selectNode })
    grapes.current = projection
    return () => { projection.dispose(); if (grapes.current === projection) grapes.current = null }
  }, [committed.documentId, committed.epoch])
  useEffect(() => { if (active) grapes.current?.project(source, lease.url, structure) }, [active, source, committed.documentId, committed.epoch, committed.revision, lease.url, structure])
  useEffect(() => { if (active) grapes.current?.select(selectedKey) }, [active, selectedKey])
  const programs: ProgramSection[] = []
  const programFiles = useMemo(() => {
    if (tab !== 'data' || !active) return []
    const html = analysis.authoring.source
    const modules = programModules(html, committed, lease)
    return [{ path: '', text: html, info: analysis.program }, ...modules
      .map(file => ({ ...file, info: inspectProgramStructure(file.text, 'module', html) }))]
  }, [tab, active, analysis, committed.binding.kind, committed.model.resources, lease])
  const scriptAction = async (script: OpenScript, type: 'undo' | 'redo' | 'save') => {
    if (!editable) return
    setBusy(true); setIssue(null)
    try {
      const api = window.desktopAPI.documents!
      const { documentId, epoch, revision } = script
      await currentScript(lease, script)
      if (type === 'save') await api.save(documentId)
      else {
        const result = await api.dispatch({ documentId, epoch, baseRevision: revision,
          actor: 'human', operationId: crypto.randomUUID(), mutation: { type } })
        if ('message' in result) throw new Error(result.message)
      }
      if (type !== 'save') onScriptChange?.()
    } catch (error) { setIssue(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  for (const { path, text: html, info: { routes, lists } } of programFiles) {
    const change = async (edit: ProgramStructureEdit) => {
      if (!editable || edit.kind === 'cell') return false
      setBusy(true)
      setIssue(null)
      try {
        if (beforeSourceEdit && !await beforeSourceEdit()) throw new Error('请先保留正在编辑的文字。')
        const result = await commitProgramEdit(committed, lease, { path, text: html, entryHtml: analysis.authoring.source }, edit)
        if (result.reload) onScriptChange?.()
        if (result.notice) setIssue(result.notice)
        return true
      } catch (error) {
        setIssue(error instanceof Error ? error.message : String(error))
        return false
      } finally { setBusy(false) }
    }
    const caption = path && ' · ' + path
    if (routes) programs.push({ key: path + ':pages', html, routes, change, caption })
    for (const list of lists) programs.push({ key: path + ':data:' + list.key, html, list, change, caption })
  }
  const tree = (children: readonly HtmlSourceNode[]) => <ul role="group">{children.map(node => <li key={node.key}>
    {node.children.length > 0 && <button type="button" aria-label={`${expanded.has(node.key) ? '折叠' : '展开'} ${nodeLabel(node)}`}
      aria-expanded={expanded.has(node.key)} onClick={() => setExpanded(previous => {
        const next = new Set(previous); if (next.has(node.key)) next.delete(node.key); else next.add(node.key); return next
      })}>{expanded.has(node.key) ? '−' : '+'}</button>}
    <button type="button" aria-pressed={selectedKey === node.key} onClick={() => selectNode(node.key)}
      title={node.kind === 'source' ? '程序和样式保留源码；可在对应页签或源码视图修改' : undefined}>{nodeLabel(node)}</button>
    {node.children.length > 0 && expanded.has(node.key) && tree(node.children)}
  </li>)}</ul>
  const styleForm = (shared: boolean) => <fieldset disabled={!editable}>
    <legend>{shared ? '修改共享规则' : '修改当前元素样式'}</legend>
    <label>CSS 属性<input aria-label={shared ? '共享 CSS 属性' : '元素 CSS 属性'} value={property} placeholder="gap / grid-template-columns"
      onChange={event => setProperty(event.target.value)} /></label>
    <label>属性值<input aria-label={shared ? '共享 CSS 属性值' : '元素 CSS 属性值'} value={propertyValue} placeholder="24px / 1fr 1fr"
      onChange={event => setPropertyValue(event.target.value)} /></label>
    <div className="html-structure-editor__actions">
      <button type="button" disabled={!property.trim() || (shared ? !rule : !selected?.address)} onClick={() => void apply({
        type: shared ? 'stylesheet' : 'style', target: shared ? rule!.address : selected!.address!, patch: { [property]: propertyValue } })}>应用样式</button>
      <button type="button" disabled={!property.trim() || (shared ? !rule : !selected?.address)} onClick={() => void apply({
        type: shared ? 'stylesheet' : 'style', target: shared ? rule!.address : selected!.address!, patch: { [property]: null } })}>移除此声明</button>
    </div>
  </fieldset>

  return <aside hidden={!active} className="html-structure-editor" aria-label="HTML 结构与样式">
    {active && target?.authorKey && !selected && <p role="status">当前内容由程序生成，尚无可对应的静态结构节点；可保留当前作者字段编辑，或在源码视图修改实现。</p>}
    <div ref={grapesContainer} hidden={tab === 'data'} aria-label="HTML 可视结构编辑" style={{ minHeight: 280, pointerEvents: editable ? undefined : 'none' }} />
    <div role="group" aria-label="HTML 编辑内容" className="html-structure-editor__tabs">
      <button type="button" aria-pressed={tab === 'structure'} onClick={() => setTab('structure')}>结构</button>
      <button type="button" aria-pressed={tab === 'styles'} onClick={() => setTab('styles')}>共享样式</button>
      <button type="button" aria-pressed={tab === 'data'} onClick={() => setTab('data')}>程序数据</button>
    </div>
    {pendingDraft && <p role="status">先应用文字或源码草稿，再修改结构和样式。</p>}
    {loading && <p role="status">正在加载当前版本的预览…</p>}
    {tab === 'structure' && nodes.some(node => node.sourceOnly) && <p>
      结构树显示原始 HTML。程序生成或重写的内容请在“程序数据”或源码中修改。
    </p>}
    {tab === 'structure' && <>
      <div className="html-structure-editor__tree" role="group" aria-label="HTML 结构树">{tree(structure.roots)}</div>
      {selected && <div className="html-structure-editor__properties">
        <strong>{nodeLabel(selected)}</strong>
        {selected.sourceOnly && <p>此节点由程序源码负责。请在源码视图修改；不会把运行结果转成静态内容。</p>}
        {!selected.address && <p>浏览器自动补充的结构没有独立源码，请选择其子节点。</p>}
        {selected.kind === 'text' && selected.address && <fieldset disabled={!editable}>
          <legend>文字</legend><textarea aria-label="结构节点文字" value={value} onChange={event => setValue(event.target.value)} />
          <button type="button" onClick={() => void apply({ type: 'text', target: selected.address!, text: value })}>应用文字</button>
        </fieldset>}
        {selected.kind === 'element' && selected.address && <>
          {styleForm(false)}
          <fieldset disabled={!editable}><legend>HTML 属性</legend>
            {Object.keys(selected.attributes).length > 0 && <div className="html-structure-editor__actions" role="group" aria-label="已有属性">
              {Object.keys(selected.attributes).map(name => <button type="button" key={name} aria-pressed={attribute === name}
                style={{ maxWidth: '100%', overflowWrap: 'anywhere' }} onClick={() => setAttribute(name)}>{name}</button>)}
            </div>}
            <label>属性名<input aria-label="HTML 属性名" value={attribute} onChange={event => setAttribute(event.target.value)} /></label>
            <label>属性值<input aria-label="HTML 属性值" value={attributeValue} onChange={event => setAttributeValue(event.target.value)} /></label>
            <div className="html-structure-editor__actions">
              <button type="button" disabled={!attribute.trim()} onClick={() => void apply({ type: 'attributes', target: selected.address!, patch: { [attribute]: attributeValue } })}>应用属性</button>
              <button type="button" disabled={!attribute.trim()} onClick={() => void apply({ type: 'attributes', target: selected.address!, patch: { [attribute]: null } })}>移除属性</button>
            </div>
          </fieldset>
        </>}
        {selected.address && selected.kind !== 'source' && !['html', 'head', 'body'].includes(selected.name) && <fieldset disabled={!editable}>
          <legend>结构顺序</legend>
          <div className="html-structure-editor__actions">
            <button type="button" disabled={!parent?.address || parent.children.findIndex(child => child.key === selectedKey) <= 0}
              onClick={() => void apply({ type: 'move', target: selected.address!, parent: parent!.address!, index: parent!.children.findIndex(child => child.key === selectedKey) - 1 })}>上移</button>
            <button type="button" disabled={!parent?.address || parent.children.findIndex(child => child.key === selectedKey) >= parent.children.length - 1}
              onClick={() => void apply({ type: 'move', target: selected.address!, parent: parent!.address!, index: parent!.children.findIndex(child => child.key === selectedKey) + 1 })}>下移</button>
            <button type="button" onClick={() => void apply({ type: 'remove', target: selected.address! })}>删除节点</button>
          </div>
          <label>移入容器<select aria-label="HTML 目标容器" value={parentKey} onChange={event => setParentKey(event.target.value)}>
            <option value="">选择容器</option>{nodes.filter(node => node.kind === 'element' && node.address && node.contentSpan).map(node =>
              <option key={node.key} value={node.key}>{nodeLabel(node)}</option>)}
          </select></label>
          <button type="button" disabled={!parentKey} onClick={() => {
            const destination = nodes.find(node => node.key === parentKey)
            if (destination?.address) void apply({ type: 'move', target: selected.address!, parent: destination.address,
              index: destination.children.filter(node => node.key !== selectedKey).length })
          }}>移到容器末尾</button>
        </fieldset>}
      </div>}
    </>}
    {tab === 'styles' && <>
      <SourcePalette rules={structure.rules} editable={editable} apply={apply} />
      <label>内联样式规则<select aria-label="共享样式规则" value={ruleIndex} onChange={event => setRuleIndex(Number(event.target.value))}>
        {structure.rules.map((rule, index) => <option key={rule.address.from} value={index}>{[...rule.context, rule.selector].join(' › ')}</option>)}
      </select></label>
      {rule ? <><p>修改 {rule.selector} 会影响所有匹配元素；保留其原有作用域。</p>
        <pre>{rule.declarations}</pre>{styleForm(true)}</> : <p>没有可定位的内联样式规则。外部 CSS 请在其源码文件中编辑。</p>}
    </>}
    <div hidden={tab !== 'data'}>
      {lease.openScripts?.map(script => {
        const file = lease.localScripts?.find(item => item.name === script.name)
        if (!file || !script.dirty && !script.undoDepth && !script.redoDepth) return null
        return <fieldset key={script.documentId} disabled={!editable}>
          <legend>{script.name}{script.dirty ? ' · 未保存' : ' · 已保存'}</legend>
          <div className="html-structure-editor__actions">
            <button type="button" disabled={!script.undoDepth} onClick={() => void scriptAction(script, 'undo')}>撤销脚本修改</button>
            <button type="button" disabled={!script.redoDepth} onClick={() => void scriptAction(script, 'redo')}>重做脚本修改</button>
            <button type="button" disabled={!script.dirty} onClick={() => void scriptAction(script, 'save')}>保存脚本</button>
            {onOpenDocument && <button type="button" onClick={() => void onOpenDocument(file.path)}>打开源码</button>}
          </div>
        </fieldset>
      })}
      <ProgramStructureEditors sources={programs} blocked={!editable} onIssue={setIssue} />
    </div>
    {tab === 'data' && <>
      {structure.data.length > 0 && <label>{hasCsv ? '内嵌数据' : 'JSON 数据源'}<select aria-label={hasCsv ? '内嵌数据' : '程序 JSON 数据源'} value={dataIndex} onChange={event => setDataIndex(Number(event.target.value))}>
        {structure.data.map((data, index) => <option key={data.address.from} value={index}>{data.name}</option>)}
      </select></label>}
      {data?.csv || data?.plain ? <HtmlCsvDataEditor key={dataIndex} data={data}
        editable={editable} apply={apply} onIssue={setIssue} /> : data ? <><p>修改原始 JSON 后重新运行预览。程序代码和互动仍由原源码负责。</p>
        <HtmlJsonDataEditor key={committed.revision + '/' + dataIndex} data={data}
          editable={editable} apply={apply} onIssue={setIssue} /></>
        : !programs.length && <p>此页未找到可直接编辑的程序页序、列表或内嵌数据。</p>}
    </>}
    <DismissibleError message={issue} onDismiss={() => setIssue(null)} />
  </aside>
}
