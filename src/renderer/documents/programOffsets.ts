import type { ComponentAuthorRecord } from '../../shared/contracts/component-platform/runtime'

type Axis = 'X' | 'Y'
type Records = Record<string, ComponentAuthorRecord>

/** A responsive drag may combine a fixed offset and a fraction of the parent. */
export function programOffsets(records: Records = {}) {
  return Object.entries(records).flatMap(([key, record]) => {
    const geometry = record.overrides.geometry
    if (!geometry) return []
    const { binding, overrides } = record
    const label = record.kind === 'text' ? overrides.text || binding.baseline
      : binding.path.at(-1)?.attributes?.alt || '图片'
    return (['X', 'Y'] as const).flatMap(axis => {
      const px = geometry[`translate${axis}`], fraction = geometry[`fraction${axis}`]
      if (!px && !fraction) return []
      const amount = [px && px.toFixed(1) + ' px', fraction && (fraction * 100).toFixed(1) + '%'].filter(Boolean).join(' 和 ')
      return [{ key, record, axis, amount, label: label.trim().slice(0, 40) || '文字' }]
    })
  })
}

export function removeProgramOffset(records: Records, key: string, axis: Axis): Records {
  const next = { ...records }
  const record = records[key]
  const overrides = { ...record.overrides }
  const geometry = { ...overrides.geometry }
  delete geometry[`translate${axis}`]
  delete geometry[`fraction${axis}`]
  // These flags select a transform target. Alone they do not describe an edit.
  if (Object.keys(geometry).some(k => k !== 'control' && k !== 'textBlock')) overrides.geometry = geometry
  else delete overrides.geometry
  if (Object.keys(overrides).length) next[key] = { ...record, overrides }
  else delete next[key]
  return next
}
