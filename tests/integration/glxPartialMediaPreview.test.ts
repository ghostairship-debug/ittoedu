// @vitest-environment node
import { expect, it } from 'vitest'
import { glxObservationFixture } from '../helpers/glxObservationFixture'
import { modelToProjectData } from '../../src/core/v2/glxDocumentModel'
import { renderGlxSource } from '../../src/main/workbench/glx/GlxPreview'
import { compileDelivery } from '../../src/core/delivery'

it('没有活工作簿的网页保留可执行的内嵌表数据，不带编辑标记', async () => {
  const { snapshot } = glxObservationFixture('展签')
  const project = modelToProjectData(snapshot.model)
  project.files['start.html'] = '<script data-guoling-workbook-snapshot>window.workbook={name:"autumn"}</script>' +
    '<p></p><script>document.querySelector("p").textContent=window.workbook.name</script>'
  const preview = await renderGlxSource(project, 'start.html', {
    editing: true, mediaUrl: () => '', renderOffice: async () => '',
  })
  const { html } = await compileDelivery(project)
  for (const page of [preview, html]) {
    expect(page).toContain('autumn')
    expect(page).not.toContain('data-guoling-workbook-snapshot')
  }
})

it('缺少配图的页面仍可打开和点选，离线导出继续报告需要补齐的文件', async () => {
  const { snapshot } = glxObservationFixture('产品页')
  const project = modelToProjectData(snapshot.model)
  project.files['start.html'] = '<h2>产品清单</h2><img alt="缺图" src="asset/cover.jpg">'
  const preview = await renderGlxSource(project, 'start.html', {
    editing: true, mediaUrl: () => '', renderOffice: async () => '',
  })
  expect(preview).toContain('产品清单')
  expect(preview).toContain('alt="缺图" src="data:,"')
  expect(preview).toContain('glx.edit.activate')
  await expect(compileDelivery(project)).rejects.toThrow('missing-source: asset/cover.jpg')
})
