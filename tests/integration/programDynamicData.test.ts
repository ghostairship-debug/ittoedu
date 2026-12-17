// @vitest-environment node
import { expect, it } from 'vitest'
import { loadBuiltinComponentSource } from '../../src/core/components/source/builtinSources'
import { createBlankProgramProject } from '../../src/core/course/createCourseProjectV10'
import { projectEntryDirectory } from '../../src/core/projectFiles/componentPlatform'
import { courseAuthorFieldTarget } from '../../src/core/tools/ToolTargets'
import { programSelectionContext } from '../../src/main/workbench/execution/programSelectionContext'
import type { DocumentModel } from '../../src/shared/workbench/document'

it('does not resurface a different record through a second caption search after matching the selected key', async () => {
  await loadBuiltinComponentSource('guoling.html-program')
  const project = createBlankProgramProject(), id = project.rootIds[0]!
  const html = `<div id="cards"></div><script>
const inventory = [
 {code:"blue",name:"天空",status:"可用",amount:34},
 {code:"green",name:"青草",status:"可用",amount:11}
]
for(const item of inventory){
 const entry=document.createElement("article")
 entry.dataset.key=item.code
 entry.textContent=item.status
 document.getElementById("cards").append(entry)
}
</script>`
  project.instances[id]!.data = { html }
  const model: DocumentModel = { kind: 'course-v10', project, resources: { components: {}, assets: {} } }
  const target = courseAuthorFieldTarget(id, { instanceId: id, kind: 'text', authorKey: 'caption', initialValue: '可用',
    bindingStatus: 'bound', scope: { 'dom:0:data-key': 'green' },
    binding: { kind: 'dom', baseline: '可用', path: [{ tag: 'article', index: 0 }] } })
  const result = programSelectionContext(model, projectEntryDirectory(model)!, [target], '把这里的数量减少两份')
  expect(result?.anchors[0]).toBeUndefined()
  expect(result?.observed).toContain('entry.html')
  const source = result?.related?.map(r => r.text).join('\n')
  expect(source).toContain('name:"青草",status:"可用",amount:11')
  expect(source).toContain('entry.textContent=item.status')
  expect(source).not.toContain('天空')
})
