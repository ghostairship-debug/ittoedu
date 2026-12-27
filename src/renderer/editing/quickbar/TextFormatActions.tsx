import { Pencil } from 'lucide-react'
import { QuickBarButton } from './SelectionQuickBar'
import type { TextNode } from '../../../shared/contracts/native-v1/types'
import { TextFormatControls, type TextFormatState } from './TextFormatControls'
import type { TextFormatShortcut } from '../../../shared/editorShortcuts'

export type TextFormatView = Pick<TextNode, 'text' | 'runs'> & { style: Pick<TextNode['style'],
  'fontFamily' | 'fontSize' | 'color' | 'bold' | 'italic' | 'underline' | 'highlightColor' | 'align' | 'lineSpacing'> }

export type TextFormatPatch = { style?: Partial<TextFormatView['style']>; fontSizeStep?: 1 | -1 }

/** Resolve runs as well as the default; mixed whole-object formatting must not pretend to be uniform. */
export function textFormatState(view: TextFormatView): TextFormatState {
  const samples = Array.from(view.text).map((_char, index) => ({ ...view.style, ...view.runs.find(run => run.start <= index && run.end > index)?.style }))
  if (!samples.length) samples.push(view.style)
  const read = <Key extends keyof TextFormatState>(key: Key): TextFormatState[Key] => {
    const first = samples[0]![key as keyof typeof view.style]
    return (samples.every(style => style[key as keyof typeof view.style] === first) ? first : 'mixed') as TextFormatState[Key]
  }
  return { bold: read('bold'), italic: read('italic'), underline: read('underline'), fontSize: read('fontSize'), fontFamily: read('fontFamily'),
    color: samples.every(style => style.color === samples[0]!.color) ? samples[0]!.color : null,
    highlightColor: samples.every(style => style.highlightColor === samples[0]!.highlightColor) ? samples[0]!.highlightColor : null }
}

export function textFormatTogglePatch(view: TextFormatView, key: TextFormatShortcut): TextFormatPatch {
  return { style: { [key]: textFormatState(view)[key] !== true } }
}

/** The same object-format controls serve professional text and a bound local text leaf. */
export function TextFormatActions({ view, patch, editText, alignment = true, highlight = true, scope = '全文', commitSizeOnBlur }: {
  view: TextFormatView; patch(patch: TextFormatPatch): void; editText?: () => void
  alignment?: boolean; highlight?: boolean; scope?: string; commitSizeOnBlur?: boolean
}) {
  const value = textFormatState(view)
  return <>
    {editText && <QuickBarButton label="编辑文字" icon={<Pencil size={14} />} onClick={editText} />}
    <TextFormatControls value={value} cssFontList scope={scope} commitSizeOnBlur={commitSizeOnBlur} onStyle={style => patch({ style })}
      onToggle={key => patch(textFormatTogglePatch(view, key))} onStep={fontSizeStep => patch({ fontSizeStep })}
      highlight={highlight} alignment={alignment ? { value: view.style.align, set: align => patch({ style: { align } }) } : undefined} />
  </>
}
