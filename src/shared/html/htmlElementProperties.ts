import { flattenHtmlSourceNodes, inspectHtmlSource, sameHtmlSourceAddress, type HtmlSourceNode } from './htmlSourceStructure'
import type { HtmlSourceEditCommand, HtmlSourceEditLeafCommand } from './sourceEditCommands'

export const elementAttributeLabels: Record<string, string> = {
  title: '提示文字', 'aria-label': '无障碍名称', alt: '替代文字', placeholder: '占位文字', href: '链接地址',
}

export function elementAttributeNames(tag: string) {
  return Object.keys(elementAttributeLabels).filter(name =>
    name === 'href' ? tag === 'a' : name === 'alt' ? tag === 'img' :
      name === 'placeholder' ? ['input', 'textarea'].includes(tag) : true)
}

/** Always use the host's current source range. No selector search or matching a second identical tag. */
export function selectedHtmlElement(source: string, range: { from: number; to: number }) {
  const address = { kind: 'element' as const, from: range.from, to: range.to }
  return flattenHtmlSourceNodes(inspectHtmlSource(source).roots)
    .find(node => node.kind === 'element' && sameHtmlSourceAddress(node.address, address))
}

/** Only one direct text node may be addressed by a single text value. Child elements stay in place. */
export function elementTextNode(node: HtmlSourceNode) {
  if (['textarea', 'title', 'noscript', 'template'].includes(node.name)) return
  const texts = node.children.filter(child => child.kind === 'text')
  return texts.length === 1 && texts[0]?.address ? texts[0] : undefined
}

type Patch = Record<string, string | null>
export function htmlElementCommand(node: HtmlSourceNode, patch: {
  style?: Patch; attributes?: Patch; text?: string
}): HtmlSourceEditCommand {
  const target = node.address
  if (!target || node.kind !== 'element') throw new Error('请重新拾取可定位的 HTML 元素。')
  const commands: HtmlSourceEditLeafCommand[] = []
  if (patch.text !== undefined) {
    const text = elementTextNode(node)
    if (!text?.address) throw new Error('此元素没有唯一的直接文字。请读取选中源码或改选具体文字，保留内部元素。')
    commands.push({ type: 'text', target: text.address, text: patch.text })
  }
  if (patch.attributes && Object.keys(patch.attributes).length) {
    const names = elementAttributeNames(node.name)
    for (const [key, value] of Object.entries(patch.attributes)) {
      if (!names.includes(key)) throw new Error('当前元素可修改的属性为 ' + names.join('、') + '，其他属性请通过源码编辑。')
      if (key === 'href' && value && /^\s*(?:javascript|data|vbscript):/i.test(value.replace(/[\t\r\n]/g, '')))
        throw new Error('请填写网页链接、相对地址或页面锚点。')
    }
    commands.push({ type: 'attributes', target, patch: patch.attributes })
  }
  if (patch.style && Object.keys(patch.style).length) commands.push({ type: 'style', target, patch: patch.style })
  if (!commands.length) throw new Error('请指定要修改的文字、属性或行内样式。')
  return commands.length === 1 ? commands[0]! : { type: 'batch', commands }
}
