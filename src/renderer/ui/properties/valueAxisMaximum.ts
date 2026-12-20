/** A fixed number of divisions needs an explicit limit. Other charts can use their automatic range. */
export function valueAxisMaximumInput(whole?: boolean, divisions?: number) {
  return {
    label: divisions ? '数值轴最大值' : '数值轴最大值（留空自动）',
    allowEmpty: !divisions,
    validate(raw: string) {
      if (!divisions && !raw.trim()) return null
      const value = Number(raw)
      if (whole ? Number.isSafeInteger(value) && value > 0 : Number.isFinite(value)) return null
      return divisions ? '请输入正整数。' : whole ? '请输入正整数，或留空使用自动范围。' : '请输入完整的有效数值，或留空使用自动范围。'
    },
  }
}
