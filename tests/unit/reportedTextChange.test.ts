import { expect, it } from 'vitest'
import { pairedTextChange } from '../../src/main/workbench/execution/reportedTextChange'

it('compares the actual source side with the sent value, independent of a reported action', () => {
  expect(pairedTextChange('“下一场” → “灯灭，故事开场！”', '下一场')).toBe('灯灭，故事开场！')
  expect(pairedTextChange('下一场 → 灯灭，故事开场！\n\n页脚未改。', '下一场')).toBe('灯灭，故事开场！')
  expect(pairedTextChange('下一场 → 开场\n\n下一场 → 开幕', '下一场')).toBeUndefined()
  for (const reply of ['已将电影名改为“灯灭，故事开场！”，其余保持原样。', '已把「下一场」替换成「灯灭，故事开场！」。',
    'I changed the heading to "灯灭，故事开场！".', '「另一场」→「这里」'])
    expect(pairedTextChange(reply, '下一场')).toBeUndefined()
})

it('leaves suggestions, questions, examples, other targets and multiple alternatives in chat', () => {
  for (const reply of ['“周日”', '可以改成“周六上午九点”。', '建议换成“周六”。', '比如：已将标题改成“周六”。',
    '未将标题改为“周六”。', '已将标题改为“周六”吗？', '已把“隔壁”改为“这里”。', '「隔壁」→「这里」',
    '已将文案改为“周末”，原稿保持原样。', '已将文案改为“周末”，也可用星期六。', '已将标题改成“周六”。上文是示例。',
    '已将标题改成“周六”，还没有得到批准。',
    '已将标题改为“周六”，或“周日”。', '已将文案改为“周末”。\n不满意还可以再换。'])
    expect(pairedTextChange(reply, '旧题名')).toBeUndefined()
})
