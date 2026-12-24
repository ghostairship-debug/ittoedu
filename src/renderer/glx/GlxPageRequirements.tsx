import { useState } from 'react'
import { combinePageRequirements, pageRequirements, type PageRequirement, type ProjectData } from '../../core/v2/guolingProject'
import { checkedVariables, draftVariables, variableFields, VariableList } from './GlxVariableList'
import type { InspectorForms } from './useGlxInspectorDrafts'

type Page = ProjectData['deck']['pages'][number]
const empty = (): PageRequirement => ({states:[],match:'all',message:''})
const size = (group:PageRequirement) => group.states.length + (group.variables?.length ?? 0)
const fallback = '请先完成前面的活动。'

function ready({states,match,message,variables,from,deny}:PageRequirement):PageRequirement {
  return { states, match, message:message.trim() || fallback,
    ...(variables?.length && {variables:checkedVariables(variables)}),
    ...(from?.length && {from}), ...(deny && {deny}) }
}

export function PageRequirements({ project, page, forms }: { project: ProjectData; page: Page; forms: InspectorForms }) {
  const key = 'requires:' + page.id
  const draft = forms.drafts.get(key)
  const groups = draftVariables(draft?.data,pageRequirements(page.requires))
  const [selected,select] = useState(0)
  const index = Math.max(0,Math.min(selected,groups.length-1))
  const active = groups[index] ?? empty()
  const count = groups.reduce((n,g) => n+size(g),0)
  function edit(items:PageRequirement[]) {
    forms.put({
      key, label:'进入条件', pageId:page.id, data:variableFields(items),
      prepare(data,current) {
        const latest = current.deck.pages.find(p => p.id === page.id)
        if (!latest || JSON.stringify(latest.requires) !== JSON.stringify(page.requires)) throw new Error('进入条件已变化，请重新选择。')
        const rules = draftVariables<PageRequirement>(data).filter(size).map(ready)
        return [{op:'page.update',pageId:page.id,patch:{requires:combinePageRequirements(rules) ?? null}}]
      },
    })
  }
  function update(patch:Partial<PageRequirement>) {
    const next = groups.slice()
    next[index] = {...active,...patch}
    edit(next)
  }
  function toggle(field:'states'|'from', id:string, checked:boolean) {
    const previous = active[field] ?? []
    update({[field]:checked ? [...previous,id] : previous.filter(v => v !== id)})
  }
  function move(to:number) {
    const next = groups.slice()
    next.splice(to,0,...next.splice(index,1))
    edit(next)
    select(to)
  }
  return <details>
    <summary>进入条件 · {count ? count + ' 项' : '不限'}</summary>
    <form {...forms.bindForm(key,() => {})}>
      <small>从其他页进入时，按顺序检查到过的状态和共享变量。只显示第一条阻止提示。空组会自动移除。</small>
      {groups.length > 1 && <>
        <select aria-label="进入条件组" value={index} onChange={e => select(Number(e.currentTarget.value))}>
          {groups.map((g,i) => <option key={i} value={i}>{i+1} · {g.message || fallback}</option>)}
        </select>
        <div className="glx-inspector__actions">
          <button type="button" disabled={!index} onClick={() => move(index-1)}>上移条件组</button>
          <button type="button" disabled={index === groups.length-1} onClick={() => move(index+1)}>下移条件组</button>
          <button type="button" onClick={() => edit(groups.filter((_,i) => i !== index))}>移除条件组</button>
        </div>
      </>}
      {(project.deck.pages.length > 2 || !!active.from) && <details>
        <summary>{active.from?.length ? '仅从指定的 ' + active.from.length + ' 页进入时检查' : '从任意页进入时检查'}</summary>
        {project.deck.pages.filter(p => p.id !== page.id).map(p => <label key={p.id} style={{display:'block'}}>
          <input type="checkbox" name="from" value={p.id} checked={!!active.from?.includes(p.id)}
            onChange={e => toggle('from',p.id,e.currentTarget.checked)}/>{p.title}
        </label>)}
      </details>}
      <label><input type="checkbox" checked={!!active.deny} onChange={e => update({deny:e.currentTarget.checked})}/>满足条件时阻止进入</label>
      <label className="glx-setting">符合<select value={active.match} onChange={e => update({match:e.currentTarget.value === 'any' ? 'any' : 'all'})}>
        <option value="all">全部满足</option><option value="any">任一满足</option>
      </select></label>
      {project.canvas.states.filter(s => s.pageId !== page.id).map(s => <label key={s.id} style={{display:'block'}}>
        <input type="checkbox" checked={active.states.includes(s.id)} onChange={e => toggle('states',s.id,e.currentTarget.checked)}/>
        {project.deck.pages.find(p => p.id === s.pageId)?.title} · {s.name}
      </label>)}
      <VariableList tests items={active.variables ?? []} variables={project.deck.variables} edit={variables => update({variables})}/>
      <label>{active.deny ? '阻止进入时提示' : '未达到时提示'}<input placeholder={fallback} value={active.message}
        onChange={e => update({message:e.currentTarget.value})}/></label>
      {!!size(active) && <button type="button" onClick={() => { select(groups.length); edit([...groups,empty()]) }}>添加条件组</button>}
      {draft && <div className="glx-inspector__actions">
        <button type="button" onClick={() => { forms.discard(key); select(0) }}>取消</button>
        <button type="submit">应用进入条件</button>
      </div>}
    </form>
  </details>
}
