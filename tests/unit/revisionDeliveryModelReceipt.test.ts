// @vitest-environment node
import { expect, it } from 'vitest'
import { agentFileReceipt, revisionDeliveryModelReceipt } from '../../src/core/tools/modelToolResult'

const read = (data: object) => ({ kind: 'read' as const, data })
const stateHint = '仅观察页面文字与控件状态，未截屏。画布内容与视觉效果需用 view.observe 的默认截图。'
const warning = '脚本的动态资源未作静态收集，运行时保留原代码。'

it('summarizes only duplicate save notices and distinguishes packaging from an observed post-action state', () => {
  const save = read({ status: 'saved', savedRevision: 6, currentRevision: 6, path: 'page.html',
    warnings: [warning, '资源位置 A', warning, '资源位置 B', warning] })
  const output = read({ status: 'written', format: 'html-offline', exportedRevision: 6,
    offlineHtml: '已内嵌 2 个本地依赖。静态分析未发现需联网的资源，运行效果须另行验证。',
    warnings: ['部分资源运行时加载。请断网打开导出的文件确认。', '其他告警'] })
  const actionReceipt = { application: 'applied', observation: 'complete', goal: 'unverified' }
  const check = { status: 'passed', matchedSteps: [0] }
  const observation = read({ detail: 'state', check, actionReceipt, diagnostics: ['保留的诊断', stateHint],
    fullObservationSource: { sourceId: 'history-key', notice: '回读全部控件。查当前页用 view.observe query。本次未截图。' } })
  const raw = { save, 'save:member': save, export: output, observation }
  const prior = structuredClone(raw)
  const projected = revisionDeliveryModelReceipt(raw)
  expect(projected).toMatchObject({
    save: read({ path: 'page.html', savedRevision: 6, warnings: [warning, '资源位置 A', '资源位置 B'], warningCounts: [3, 1, 1] }),
    'save:member': agentFileReceipt('file.save', save),
    export: read({ exportedRevision: 6, offlineHtml: '已内嵌 2 个本地依赖。静态分析未发现需联网的资源。打包信息不包含断网实测。',
      warnings: ['部分资源运行时加载。', '其他告警'] }),
    observation: read({ actionReceipt, check, diagnostics: ['保留的诊断', expect.stringContaining('终态未截图')],
      fullObservationSource: { sourceId: 'history-key', notice: '回读全部控件。本次未截图。' } }),
  })
  expect(projected.export).toEqual(agentFileReceipt('document.export', output))
  expect(raw).toEqual(prior)
})

it('preserves an unresolved action, image references, failed delivery and skipped review', () => {
  const unresolved = read({ detail: 'state', errors: [{ level: 'error', message: '脚本异常' }],
    actionReceipt: { application: 'unknown' }, check: { status: 'unverified' } })
  for (const observation of [unresolved, read({ image: { resourceId: 'picture' }, diagnostics: ['资源未加载'] }),
    { kind: 'error', message: '结果未知，请用 view.observe 确认，不要重发。' }]) {
    const receipt = { observation, save: read({ status: 'rejected', warnings: [warning, warning] }),
      export: read({ status: 'rejected', reason: '已改稿' }), skipped: '未继续交付。' }
    expect(revisionDeliveryModelReceipt(receipt)).toEqual(receipt)
  }
})
