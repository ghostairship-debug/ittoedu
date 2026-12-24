import { useId } from 'react'
import type { Variable, VariableTest, VariableValue } from '../../shared/workbench/glxVariables'

const comparisons = { '==':'等于', '!=':'不等于', '>':'大于', '>=':'大于等于', '<':'小于', '<=':'小于等于', exists:'是否存在' }
const defaults = { string:'', number:0, boolean:true, null:null }
type Props = {
  variables?: readonly Variable[]
  item: Variable
  mode?: 'addVariable'|'setVariable'|'clearVariable'
  op?: VariableTest['op']
  change(item: Variable & { op?: VariableTest['op'] }): void
}

export function GlxVariableFields({ item, variables, mode, op, change }:Props) {
  const list = useId()
  const { name, value } = item
  const exists = op === 'exists'
  const ordered = op && !exists && op !== '==' && op !== '!='
  const number = typeof value === 'number'
  const update = (v:VariableValue) => change({name, value:v, op})
  return <>
    <input aria-label="共享变量名" type="text" autoComplete="off" list={variables?.length ? list : undefined}
      placeholder="变量名，如 得分" value={name} onChange={e => {
        const name = e.currentTarget.value
        const initial = variables?.find(v => v.name === name)
        change({ name, op, value:initial && !exists && !ordered && mode !== 'addVariable' ? initial.value : value })
      }}/>
    {!!variables?.length && <datalist id={list}>{variables.map(v => <option key={v.name} value={v.name}/>)}</datalist>}
    {mode !== 'clearVariable' && <div style={{display:'flex',gap:4,minWidth:0,alignItems:'center'}}>
      {op && <select aria-label="变量比较方式" style={{minWidth:0}} value={op} onChange={e => {
        const next = e.currentTarget.value as VariableTest['op']
        const previous = exists ? variables?.find(v => v.name === name)?.value : value
        change({name,op:next,value:next === 'exists' ? true : next === '==' || next === '!='
          ? previous === undefined ? '' : previous : typeof previous === 'number' ? previous : 0})
      }}>{Object.entries(comparisons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}
      {!exists && !ordered && mode !== 'addVariable' && <select aria-label="变量值类型" style={{minWidth:0}}
        value={value === null ? 'null' : typeof value}
        onChange={e => update(defaults[e.currentTarget.value as keyof typeof defaults])}>
        <option value="string">文字</option><option value="number">数字</option>
        <option value="boolean">是非</option><option value="null">空值</option>
      </select>}
      {typeof value === 'boolean'
        ? <select aria-label="变量值" style={{minWidth:0}} value={String(value)} onChange={e => update(e.currentTarget.value === 'true')}>
          <option value="true">{exists ? '存在' : '是'}</option><option value="false">{exists ? '不存在' : '否'}</option>
        </select>
        : value !== null && <input aria-label="变量值" style={{minWidth:0}} type={number ? 'number' : 'text'} step="any"
          placeholder={mode === 'addVariable' ? '增加量，可为负' : '值'} value={number && !Number.isFinite(value) ? '' : String(value)}
          onChange={e => update(number ? e.currentTarget.valueAsNumber : e.currentTarget.value)}/>}
    </div>}
  </>
}
