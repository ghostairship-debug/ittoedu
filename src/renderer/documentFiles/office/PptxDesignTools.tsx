import {
  queryElementLink, querySlideAnimations, querySlideBackground, querySlideHidden, querySlideLayout,
  querySlideNotes, querySlideTransition, SLIDE_TRANSITION_TYPES, transitionDirections,
  type EditAnimationStep, type Editor, type SlideId, type SlideTransitionInput,
} from '@web-ppt/edit-core'
import type { SlideEditor } from '@web-ppt/editor'
import { ArrowDown, ArrowUp, Image, Link2, ListOrdered, PanelsTopLeft, Play, RotateCcw, Trash2 } from 'lucide-react'
import { RibbonButton, RibbonGroup, RibbonRow } from './OfficeRibbon'
import { QuickBarPopoverButton } from '../../editing/quickbar/SelectionQuickBar'
import { pptxObjectSelection, pptxTextShapeSelection } from './pptxCanvasCommands'
import './pptxDesignTools.css'

type Props = {
  editor: Editor
  page: SlideId
  disabled: boolean
  currentView(): SlideEditor | null
  canvas(action: (editor: Editor, page: SlideId) => void): void
  onError(error: unknown): void
}
const transitions: Record<SlideTransitionInput['type'], string> = {
  none: '无切换', fade: '淡化', cut: '切出', push: '推进', pull: '揭开', cover: '覆盖', wipe: '擦除', split: '拆分',
  zoom: '缩放', dissolve: '溶解', checker: '棋盘', blinds: '百叶窗', comb: '梳理', wheel: '轮辐', circle: '圆形',
  diamond: '菱形', plus: '十字形', wedge: '扇形', newsflash: '新闻快报', randomBar: '随机线条', strips: '条纹',
  vortex: '涡流', switch: '切换', flip: '翻转', ripple: '涟漪', honeycomb: '蜂窝', glitter: '闪耀', warp: '扭曲',
  flythrough: '穿越', flash: '闪光', shred: '粉碎', reveal: '揭示', wheelReverse: '反向轮辐', ferris: '摩天轮',
  gallery: '画廊', conveyor: '传送带', pan: '平移', doors: '门', window: '窗', prism: '棱镜', morph: '平滑',
}
const directions: Record<string, string> = {
  l: '向左', r: '向右', u: '向上', d: '向下', horz: '水平', vert: '垂直', in: '向内', out: '向外',
  lu: '左上', ld: '左下', ru: '右上', rd: '右下',
}
const effects = { appear: '出现', fade: '淡化', fly: '飞入', wipe: '擦除', zoom: '缩放', dissolve: '溶解', spin: '旋转', grow: '放大' }
const kinds = { entrance: '进入', exit: '退出', emphasis: '强调', motion: '路径' }
const triggers = { click: '单击时', withPrev: '与上一动画同时', afterPrev: '上一动画之后' }
const milliseconds = (value: number, choices: number[]) => [...new Set([...choices, value])].sort((a,b) => a-b)
  .map(ms => <option key={ms} value={ms}>{ms / 1000} 秒</option>)
const duration = (value: number) => milliseconds(value, [250, 500, 750, 1000, 1500, 2000, 3000, 5000])

export function colorHex(source?: string): string {
  const channels = source?.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)?.slice(1, 4)
  return channels ? '#' + channels.map(n => Number(n).toString(16).padStart(2, '0')).join('')
    : /^#[\da-f]{6}$/i.test(source ?? '') ? source! : '#ffffff'
}

/** Commands always bind to the slide shown when the user opened the tool.
 * The SDK model and the existing file draft own changes, undo and save. */
function run(props: Props, apply: (editor: Editor, id: SlideId, view: SlideEditor) => void) {
  props.canvas((editor, id) => {
    const view = props.currentView()
    if (!view || editor !== props.editor || id !== props.page) throw new Error('当前页已变化，请重新打开工具。')
    apply(editor, id, view)
  })
}

export function PptxDesignTools(props: Props) {
  const { editor, page } = props, doc = editor.doc
  const hidden = querySlideHidden(doc, [page]).value
  const background = querySlideBackground(doc, [page]), layout = querySlideLayout(doc, [page])
  const selected = pptxObjectSelection(editor, page)
  const kind = selected.length === 1 ? doc.elements[selected[0]]?.src.kind : null
  const linkable = kind === 'shape' || kind === 'image' || kind === 'group'
  const link = linkable ? queryElementLink(doc, selected).value : null
  return <>
    <RibbonGroup label="幻灯片">
      <RibbonRow><PanelsTopLeft size={15} /><select disabled={props.disabled} aria-label="当前页版式" value={layout.value ?? ''} onChange={event => {
        const layoutId = event.target.value
        run(props, (ed, id) => ed.exec({ type: 'SetLayout', id, layoutId }))
      }}>
        {!layout.value && <option value="" disabled>选择版式</option>}
        {doc.layoutOrder.map((id, index) => <option key={id} value={id}>{doc.layouts[id]?.name || '版式 ' + (index + 1)}</option>)}
      </select></RibbonRow>
      <RibbonRow>
        <label><input type="checkbox" disabled={props.disabled} checked={hidden}
          onChange={() => run(props, (ed, id) => ed.exec({ type: 'SetHidden', id, v: !hidden }))} />放映时隐藏此页</label>
      </RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="背景">
      <RibbonButton icon={Image} label="背景图片" caption="图片" disabled={props.disabled} onClick={() => run(props, (_ed, _id, view) => {
        void view.chooseBackgroundImage().catch(props.onError)
      })} />
      <div className="office-ribbon__stack">
        <RibbonRow>
          <label>背景色<input type="color" aria-label="当前页背景色" disabled={props.disabled}
            value={colorHex(background.value?.type === 'solid' ? background.value.color : undefined)} onChange={event => {
              const color = event.target.value
              run(props, (ed, id) => ed.exec({ type: 'SetBackground', id, fill: { type: 'solid', color } }))
            }} /></label>
        </RibbonRow>
        <RibbonRow>
          <button type="button" disabled={props.disabled || !background.direct}
            onClick={() => run(props, (ed, id) => ed.exec({ type: 'SetBackground', id, fill: null }))}>恢复背景</button>
        </RibbonRow>
      </div>
    </RibbonGroup>
    <RibbonGroup label="对象链接">
      <RibbonRow>点击时跳转到</RibbonRow>
      <RibbonRow><Link2 size={15} /><select aria-label="点击对象跳转到幻灯片" disabled={props.disabled || !linkable}
        value={link?.kind === 'slide' ? link.slideId : link ? 'other' : ''} onChange={event => {
          const slideId = event.target.value
          run(props, (ed, id) => {
            const ids = pptxObjectSelection(ed, id)
            if (ids.length !== 1 || ids[0] !== selected[0]) throw new Error('选中的对象已变化。')
            ed.exec({ type: 'SetLink', id: ids[0]!, target: slideId ? { kind: 'slide', slideId } : { kind: 'none' } })
          })
        }}>
        <option value="">{linkable ? '无链接' : kind ? '此对象不支持' : '请选择一个对象'}</option>
        {link && link.kind !== 'slide' && <option value="other" disabled>保留原有链接</option>}
        {doc.slideOrder.map((id, index) => <option value={id} key={id}>第 {index + 1} 页</option>)}
      </select></RibbonRow>
    </RibbonGroup>
    <RibbonGroup label="本页备注">
      <textarea aria-label="演讲者备注" rows={2} disabled={props.disabled} className="pptx-ribbon__notes"
        value={querySlideNotes(doc, [page]).value} onChange={event => {
          const text = event.target.value
          run(props, (ed, id) => ed.exec({ type: 'SetNotes', id, text }))
        }} placeholder="添加演讲者备注" />
    </RibbonGroup>
  </>
}

function animationLabel(editor: Editor, step: EditAnimationStep, index: number) {
  const source = editor.doc.elements[step.target]?.src
  const shape = source?.kind === 'shape' && editor.effectiveElement(step.target)
  const text = shape && shape.kind === 'shape' && shape.text?.paragraphs
    .map(p => p.runs.map(run => run.text).join('')).join(' ').trim()
  const name = source?.name || '对象'
  return <span title={name}>{index + 1}. {text || name} · {kinds[step.kind]} {step.effect && effects[step.effect]}</span>
}

export function PptxMotionTools(props: Props & { timingPanel(node: HTMLDivElement | null): void }) {
  const { editor, page } = props
  const transition = querySlideTransition(editor.doc, [page])
  const source = transition.value, type = source?.type ?? 'none'
  const dirs = transitionDirections(type)
  const { value: steps, sourceReadonly, direct } = querySlideAnimations(editor.doc, [page])
  const textShape = pptxTextShapeSelection(editor, page)
  const selected = pptxObjectSelection(editor, page, textShape)
  const setTransition = (t: SlideTransitionInput | null) => run(props, (ed, id) => ed.exec({ type: 'SetTransition', id, t }))
  const setSteps = (next: readonly EditAnimationStep[] | null, selectAfter?: typeof textShape) => run(props, (ed, slideId) => {
    if (querySlideAnimations(ed.doc, [slideId]).sourceReadonly) throw new Error('此页包含复杂动画，仅支持预览。')
    ed.exec({ type: 'SetAnimations', slideId, steps: next })
    // A rejected command must leave the editable text and caret intact.
    if (selectAfter) ed.select(selectAfter)
  })
  const replace = (index: number, next: EditAnimationStep) => setSteps(steps.map((step, i) => i === index ? next : step))
  const move = (index: number, to: number) => {
    const next = [...steps]
    next.splice(to, 0, ...next.splice(index, 1))
    setSteps(next)
  }
  const append = (value: string) => {
    const [kind, effect] = value.split(':')
    if (!selected.length || !effect) return
    const added = selected.map((target, index): EditAnimationStep => {
      // The editor accepts 60 ms at minimum, including step-start / step-end effects.
      const timing = { target, trigger: index ? 'withPrev' as const : 'click' as const, durationMs: effect === 'appear' ? 60 : 500, delayMs: 0 }
      if (kind === 'emphasis' && (effect === 'spin' || effect === 'grow')) return { ...timing, kind, effect }
      if ((kind === 'entrance' || kind === 'exit') && (effect === 'appear' || effect === 'fade' || effect === 'fly'
        || effect === 'wipe' || effect === 'zoom' || effect === 'dissolve')) return { ...timing, kind, effect }
      throw new Error('动画类型无效。')
    })
    setSteps([...steps, ...added], textShape)
  }
  return <>
    <RibbonGroup label="页面切换">
      <RibbonButton icon={Play} label="预览切换" caption="预览" disabled={props.disabled || type === 'none'} onClick={() => run(props, (_ed, _id, view) => {
        void view.previewTransition().catch(props.onError)
      })} />
      <div className="office-ribbon__stack pptx-ribbon__transition">
        <RibbonRow>
          <select disabled={props.disabled} aria-label="幻灯片切换效果" value={type} onChange={event => {
            const choice = SLIDE_TRANSITION_TYPES.find(item => item === event.target.value)
            if (choice) setTransition({ type: choice })
          }}>{SLIDE_TRANSITION_TYPES.map(key => <option value={key} key={key}>{transitions[key]}</option>)}</select>
          {dirs.length > 0 && <select disabled={props.disabled} aria-label="切换方向" value={source?.dir ?? ''} onChange={event => setTransition({ ...source, type, dir: event.target.value })}>
            {!source?.dir && <option value="" disabled>默认方向</option>}
            {dirs.map(dir => <option key={dir} value={dir}>{directions[dir] ?? dir}</option>)}
          </select>}
          <RibbonButton icon={RotateCcw} label="恢复页面切换" disabled={props.disabled || !transition.direct} onClick={() => setTransition(null)} />
        </RibbonRow>
        <RibbonRow>
          {type !== 'none' && <select disabled={props.disabled} aria-label="切换时长" value={source?.durationMs} onChange={event => setTransition({ ...source, type, durationMs: Number(event.target.value) })}>
            {duration(source?.durationMs ?? 750)}
          </select>}
          <button type="button" disabled={props.disabled || editor.doc.slideOrder.length < 2} onClick={() => run(props, ed => {
            const t: SlideTransitionInput = !source || type === 'none' ? { type: 'none' }
              : { type, durationMs: source.durationMs, ...(source.dir ? { dir: source.dir } : {}), ...(source.morphBy ? { morphBy: source.morphBy } : {}) }
            ed.transaction(tx => tx.exec(...ed.doc.slideOrder.map(id => ({ type: 'SetTransition' as const, id, t }))), '统一幻灯片切换')
          })} aria-label="将此切换应用到全部幻灯片">应用到全部</button>
        </RibbonRow>
      </div>
    </RibbonGroup>
    <RibbonGroup label="对象动画">
      <RibbonButton icon={Play} label="预览动画" caption="预览" disabled={props.disabled || !steps.length && !sourceReadonly}
        onClick={() => run(props, (_ed, _id, view) => { void view.previewAnimations().catch(props.onError) })} />
      {sourceReadonly ? <span className="pptx-ribbon__readonly">复杂动画仅可预览，请在 PowerPoint 中调整。</span> :
        <div className="office-ribbon__stack">
          <RibbonRow><select aria-label="为选中对象添加动画" disabled={props.disabled || !selected.length} value="" onChange={event => append(event.target.value)}>
            <option value="" disabled>{selected.length ? '添加动画' : '先选择对象'}</option>
            {(['entrance','emphasis','exit'] as const).map(kind => <optgroup label={kinds[kind]} key={kind}>
              {Object.entries(effects).filter(([effect]) => ['spin','grow'].includes(effect) === (kind === 'emphasis'))
                .map(([key, name]) => <option key={key} value={kind + ':' + key}>{kind === 'exit' && key === 'fly' ? '飞出' : kind === 'exit' && key === 'appear' ? '消失' : name}</option>)}
            </optgroup>)}
          </select></RibbonRow>
          <RibbonRow>
            <QuickBarPopoverButton label="动画顺序和计时" text={`动画顺序 (${steps.length})`} icon={<ListOrdered size={15} />}
              disabled={props.disabled || !steps.length}>
              {() => <div className="pptx-design" ref={props.timingPanel}>
                {steps.map((step, index) => <div className="pptx-design__step" key={index}>
                  <div className="pptx-design__row">
                    {animationLabel(editor, step, index)}
                    <button type="button" aria-label={'上移动画 ' + (index + 1)} disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp size={13} /></button>
                    <button type="button" aria-label={'下移动画 ' + (index + 1)} disabled={index === steps.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={13} /></button>
                    <button type="button" aria-label={'删除动画 ' + (index + 1)} onClick={() => setSteps(steps.filter((_, i) => i !== index))}><Trash2 size={13} /></button>
                  </div>
                  <select aria-label={'动画触发 ' + (index + 1)} value={step.trigger} onChange={event => replace(index, { ...step, trigger: event.target.value as EditAnimationStep['trigger'] })}>
                    {Object.entries(triggers).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                  </select>
                  <div className="pptx-design__row">
                    <label>时长<select aria-label={'动画时长 ' + (index + 1)} value={step.durationMs} onChange={event => replace(index, { ...step, durationMs: Number(event.target.value) })}>{duration(step.durationMs)}</select></label>
                    <label>延迟<select aria-label={'动画延迟 ' + (index + 1)} value={step.delayMs} onChange={event => replace(index, { ...step, delayMs: Number(event.target.value) })}>{milliseconds(step.delayMs, [0, 250, 500, 1000, 2000, 3000, 5000])}</select></label>
                  </div>
                </div>)}
              </div>}
            </QuickBarPopoverButton>
            <RibbonButton icon={RotateCcw} label="恢复对象动画" disabled={props.disabled || !direct} onClick={() => setSteps(null)} />
          </RibbonRow>
        </div>}
    </RibbonGroup>
  </>
}
