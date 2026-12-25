export type Values = Record<string, string | number | boolean>
type Item = { id: string; label: string; values: Values; context?: unknown }
export type StudioChange = { id: string; patch: Values }
export type Selection = { scope: string; items: Item[] }
export type ProposalTarget = Selection & {
  resolve?(changes: StudioChange[], intent: unknown, notice?: (message: string) => void): StudioChange[]
}
export const fieldNames: Record<string, string> = {
  name: '名称', label: '标题', title: '标题', task: '任务', text: '文字', caption: '字幕', start: '起点', end: '终点', muted: '静音',
  width: '宽度', height: '高度', x: '横坐标', y: '纵坐标', rotation: '旋转', opacity: '不透明度',
  color: '颜色', fontSize: '字号', radius: '圆角', fit: '适配', bold: '粗体', align: '对齐', blend: '混合模式',
  border: '描边', borderWidth: '描边宽度', gradient: '渐变色', gradientAngle: '渐变角度', flip: '水平翻转', flipY: '垂直翻转', hidden: '隐藏图层',
  position: '顺序', seconds: '时长（秒）', offset: '字幕偏移（秒）', volume: '音量', rate: '播放倍速', ratio: '画幅', source: '素材号',
}

/** Validate against both the sent and the current selection. The editor owning
 * the draft still checks its own units and invariants and performs one edit. */
export function studioChanges(reply: string, sent: Selection, current: ProposalTarget, notice?: (message: string) => void): StudioChange[] {
  const json = reply.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? reply
  let result
  try { result = JSON.parse(json) } catch { throw new Error('未收到可应用的修改，可以在下方继续说明。') }
  const intent = result?.intent
  if (intent !== undefined && !current.resolve) throw new Error('当前对象不支持这项操作。')
  const input = result?.changes ?? (intent !== undefined ? [] : null)
  if (!Array.isArray(input)) throw new Error('没有可应用的修改。')
  // A numbered layout or timeline is relative to the selection at submission.
  if (intent !== undefined && (sent.scope !== current.scope || sent.items.length !== current.items.length ||
    sent.items.some((item, i) => current.items[i].id !== item.id))) throw new Error('选区或顺序已变动，请重新提出修改。')
  const direct = checkedChanges(input.map(change => {
    const id = change?.id
    return typeof id === 'number' || typeof id === 'string' && /^\d+$/.test(id)
      ? { ...change, id: sent.items[Number(id) - 1]?.id } : change
  }), sent, current, intent !== undefined)
  const changes = current.resolve ? checkedChanges(current.resolve(direct, intent, notice), sent, current) : direct
  if (!changes.length) throw new Error('所选属性没有变化。')
  return changes
}

function checkedChanges(input: StudioChange[], sent: Selection, current: Selection, forIntent = false) {
  const changes: StudioChange[] = [], seen = new Set<string>()
  for (const change of input) {
    const before = sent.items.find(item => item.id === change?.id)
    const now = current.items.find(item => item.id === change?.id)
    if (sent.scope !== current.scope || !before || !now || seen.has(before.id)) throw new Error('目标不在原选区内、已移除或重复。请重新选择后再试。')
    seen.add(before.id)
    if (!change.patch || typeof change.patch !== 'object' || Array.isArray(change.patch)) throw new Error('未收到可用的属性。')
    const patch: Values = {}
    for (const [key, value] of Object.entries(change.patch as Values)) {
      const original = before.values[key]
      if (!Object.hasOwn(before.values, key) || typeof value !== typeof original || typeof value === 'number' && !Number.isFinite(value))
        throw new Error(`无法修改属性「${key}」，请核对字段和取值。`)
      // At a different rate, keeping the same playback duration changes
      // the source out-point. Preserve that constraint through both passes.
      const retimed = key === 'seconds' && change.patch.rate !== undefined && change.patch.rate !== before.values.rate
      if (!retimed && original === value && (!forIntent || now.values[key] !== original)) continue
      if (now.values[key] !== original) throw new Error(`「${before.label}」的${fieldNames[key] ?? key}已变动，请按当前选区重新提出修改。`)
      patch[key] = value
    }
    if (Object.keys(patch).length) changes.push({ id: before.id, patch })
  }
  return changes
}
