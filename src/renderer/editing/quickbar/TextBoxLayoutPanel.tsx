import { useState } from 'react'
import { fitTextBox, type TextBoxSample } from './fitTextBox'
import './textBoxLayout.css'

export function TextBoxLayoutPanel({ writingMode, single, sample, onApply }: {
  writingMode?: string; single?: boolean; sample?: TextBoxSample; onApply(patch: Record<string, string>): void
}) {
  const [notice, setNotice] = useState('')
  const [align, setAlign] = useState(''), [line, setLine] = useState('')
  const [background, setBackground] = useState(''), [overflow, setOverflow] = useState('')
  const [mode, setMode] = useState(''), [emphasis, setEmphasis] = useState(''), [vertical, setVertical] = useState('')
  const direction = mode || writingMode
  const upright = direction?.startsWith('vertical')
  // Keep the controls physical. In a vertical writing mode text-align acts on
  // the top/bottom axis and align-content distributes whole columns.
  const across = align === 'center' ? 'center' : (align === 'left') === (direction === 'vertical-lr') ? 'start' : 'end'
  const patch: Record<string, string> = {
    ...(mode && { 'writing-mode': mode }),
    ...(line && { 'line-height': line }),
    ...(background && { 'background-color': background }),
    ...(emphasis && { 'text-emphasis-style': emphasis, 'text-emphasis-position': 'under right' }),
    ...(align && (upright ? { 'align-content': across } : { 'text-align': align })),
    ...(vertical && (upright ? { 'text-align': vertical } : { 'align-content': vertical })),
    ...(overflow === 'grow' ? { height: 'auto', 'max-height': 'none', overflow: 'visible', 'overflow-wrap': 'anywhere' }
      : overflow === 'widen' ? { width: 'max-content', 'max-width': 'none', overflow: 'visible', 'overflow-wrap': 'anywhere' }
      : overflow === 'fill' ? { width: '100%', height: '100%', 'box-sizing': 'border-box' }
      : (overflow === 'auto' || overflow === 'hidden') && { overflow }),
  }
  function apply() {
    if (sample && overflow === 'shrink') {
      const fit = fitTextBox(sample, patch)
      if (fit.status === 'overflow') return setNotice('缩小字号仍会溢出。请调整行距或放大文字框。')
      if (fit.status === 'fits' && !Object.keys(patch).length) return setNotice('当前文字已在框内，无需缩小。')
      if (fit.status === 'shrink') {
        patch['font-size'] = fit.size + 'px'
        patch['line-height'] = fit.line
      }
    }
    onApply(patch)
  }
  return <>
    <div className="text-box-layout-row">
      <label>文字方向<select aria-label="文字方向" value={mode} onChange={e => {
        setMode(e.target.value)
        if (align === 'justify' && (e.target.value || writingMode)?.startsWith('vertical')) setAlign('')
      }}>
        <option value="">保持原值</option><option value="horizontal-tb">横排</option>
        <option value="vertical-rl">竖排，向左换列</option><option value="vertical-lr">竖排，向右换列</option>
      </select></label>
      <label>着重号<select aria-label="着重号" value={emphasis} onChange={e => setEmphasis(e.target.value)}>
        <option value="">保持原值</option><option value="filled circle">实心圆点</option>
        <option value="open circle">空心圆点</option><option value="none">无</option>
      </select></label>
    </div>
    <div className="text-box-layout-row">
      <label>水平对齐<select aria-label="段落对齐" value={align} onChange={e => setAlign(e.target.value)}>
        <option value="">保持原值</option><option value="left">左对齐</option><option value="center">居中</option>
        <option value="right">右对齐</option>{!upright && <option value="justify">两端对齐</option>}
      </select></label>
      <label>垂直对齐<select aria-label="垂直对齐" value={vertical} onChange={e => setVertical(e.target.value)}>
        <option value="">保持原值</option><option value="start">顶部</option><option value="center">居中</option>
        <option value="end">底部</option>
      </select></label>
    </div>
    <div className="text-box-layout-row">
      <label>行距<select aria-label="段落行距" value={line} onChange={e => setLine(e.target.value)}>
        <option value="">保持原值</option>{[1, 1.25, 1.5, 1.75, 2].map(v => <option key={v} value={v}>{v} 倍</option>)}
      </select></label>
      <label>底色<select aria-label="段落底色" value={background} onChange={e => setBackground(e.target.value)}>
        <option value="">保持原值</option><option value="transparent">无底色</option>
        <option value="#fff4c2">浅黄</option><option value="#dff6e8">浅绿</option><option value="#e2efff">浅蓝</option>
      </select></label>
    </div>
    <label>文字框大小与溢出<select aria-label="段落溢出" value={overflow} onChange={e => { setNotice(''); setOverflow(e.target.value) }}>
      <option value="">保持原值</option><option value="grow">随内容增高</option><option value="widen">随内容增宽</option>
      <option value="fill">填满父容器</option><option value="auto">保留框高并滚动</option><option value="hidden">保留框高并裁切</option>
      {sample && <option value="shrink">按当前框缩小字号</option>}
    </select></label>
    {overflow === 'shrink' && <small role="status">{notice || '按当前文字和框内尺寸计算一次，后续改字可重新适配。'}</small>}
    <button type="button" className="secondary-button" disabled={!Object.keys(patch).length && !(sample && overflow === 'shrink')}
      onClick={apply}>{single ? '应用到文字框' : '应用到选中段落'}</button>
  </>
}
