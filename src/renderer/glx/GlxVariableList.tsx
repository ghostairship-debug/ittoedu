import { useMemo, useState } from 'react'
import { pageRequirements, type ProjectData } from '../../core/v2/guolingProject'
import { gestureVariableUses } from '../../shared/html/v2/glxGesture'
import type { Variable, VariableTest } from '../../shared/workbench/glxVariables'
import type { InspectorForms } from './useGlxInspectorDrafts'
import { GlxVariableFields } from './GlxVariableFields'

export function variableFields(items: unknown[]) {
  // An unfinished numeric input is not a request to store null.
  const data = new FormData()
  data.set('variables',JSON.stringify(items,(_,v) => Number.isNaN(v) ? {} : v))
  return data
}
export function draftVariables<T>(data: FormData | undefined, initial?: T[]): T[] {
  if (!data?.has('variables')) return initial ?? []
  return JSON.parse(String(data.get('variables')),(key,v) => key === 'value' && v && typeof v === 'object' ? NaN : v)
}
export function checkedVariables<T extends Variable>(items: T[]): T[] {
  if (items.some(v => !v.name.trim() || Number.isNaN(v.value))) throw new Error('请填写变量名和有效的变量值。')
  return items.map(item => ({...item,name:item.name.trim()}))
}

export function VariableList<T extends Variable | VariableTest>({items, variables, tests, edit}:{
  items:T[]; variables?: Variable[]; tests?: boolean; edit(items:T[]):void
}) {
  return <div onChange={e => e.stopPropagation()}>
    {items.map((item,i) => <div key={i} style={{display:'grid',gap:4,marginBottom:8}}>
      <GlxVariableFields item={item} variables={variables} op={tests ? (item as VariableTest).op : undefined}
        change={next => edit(items.map((v,j) => j === i ? next as T : v))}/>
      <button type="button" onClick={() => edit(items.filter((_,j) => i !== j))}>
        {tests ? '移除条件' : '移除初值'} {item.name}
      </button>
    </div>)}
    <button type="button" onClick={() => edit([...items,{name:'',value:0,...(tests && {op:'=='})} as T])}>
      {tests ? '添加变量条件' : '添加共享变量'}
    </button>
  </div>
}

function variableUses(project: ProjectData) {
  const uses = new Map<string, Set<string>>()
  function note(name:string, site:string) {
    if (!uses.has(name)) uses.set(name,new Set())
    uses.get(name)!.add(site)
  }
  for (const page of project.deck.pages) for (const [i,group] of pageRequirements(page.requires).entries())
    for (const test of group.variables ?? []) note(test.name,page.title + ' · 进入条件 ' + (i+1))
  for (const [path,source] of Object.entries(project.files)) {
    if (!/\.html?$/i.test(path)) continue
    for (const {name,selector,role,disabled} of gestureVariableUses(source))
      note(name,path + ' · ' + selector + (role === 'condition' ? ' · 条件' : ' · 动作') + (disabled ? '（已停用）' : ''))
  }
  return [...uses]
}

export function GlxPageVariables({project, pageId, forms}: {project:ProjectData; pageId:string; forms:InspectorForms}) {
  const key = 'variables'
  const draft = forms.drafts.get(key)
  const items = draftVariables(draft?.data,project.deck.variables)
  const [expanded,expand] = useState(false)
  const uses = useMemo(() => expanded ? variableUses(project) : [],[project,expanded])
  function edit(values:Variable[]) {
    forms.put({
      key, label:'共享变量', pageId, data:variableFields(values),
      prepare(data,current) {
        if (JSON.stringify(current.deck.variables) !== JSON.stringify(project.deck.variables))
          throw new Error('共享变量初值已变化，请核对。')
        const variables = checkedVariables(draftVariables<Variable>(data))
        if (new Set(variables.map(v => v.name)).size !== variables.length) throw new Error('共享变量名重复。')
        return [{op:'page.update',pageId,patch:{},variables:variables.length ? variables : null}]
      },
    })
  }
  return <details onToggle={e => expand(e.currentTarget.open)}>
    <summary>共享变量 · {items.length} 个初值</summary>
    <small>全作品共用。互动也可以直接设置新变量。移除或更改初值名称会保留原有互动对该名称的引用。</small>
    <form {...forms.bindForm(key,() => edit(items))}>
      <VariableList items={items} edit={edit}/>
      {draft && <div className="glx-inspector__actions">
        <button type="button" onClick={() => forms.discard(key)}>取消</button>
        <button type="submit">应用共享变量</button>
      </div>}
    </form>
    {uses.map(([name,sites]) => <details key={name}>
      <summary>{name} · {sites.size} 处引用</summary>
      {[...sites].map(site => <div key={site}>{site}</div>)}
    </details>)}
  </details>
}
