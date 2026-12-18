import { useSyncExternalStore } from 'react'
import type { ComponentInstance } from '../../shared/contracts/component-platform'
import type { CourseV10DocumentBridge } from '../documents/CourseV10DocumentBridge'
import { ComponentSourceEditor } from '../components/ComponentSourceEditor'
import { isLinkableProgram } from '../../core/course/embeddedProgram'

/** The shared source entry edits the formal definition/files, never a V4 package projection. */
export function ComponentSourcesEditor({ instance, bridge, documentId, report }: {
  instance?: ComponentInstance; bridge: CourseV10DocumentBridge; documentId: string; report(message: string): void
}) {
  const view = useSyncExternalStore(bridge.subscribe, bridge.read)
  const project = view.views.find(item => item.documentId === documentId)?.model.project
  const definition = instance && project?.definitions[instance.definitionId]
  const instances = Object.values(project?.instances ?? {})
  const count = instances.filter(value => value.definitionId === definition?.id && !value.implementationOverride).length
  const sourceId = instance?.authoring?.programView?.assetId
  const program = project && instance && isLinkableProgram(project, instance)
  return <section className="developer-card component-source-editor">
    {definition && <p>组件定义 · {count} 个实例继承此实现{definition.version ? ` · ${definition.version}` : ''}；有独立实现的实例保持独立。</p>}
    {program && <p>{sourceId ? `网页原件 · ${instances.filter(item => item.authoring?.programView?.assetId === sourceId).length} 处展示共用此原件。`
      : instance.authoring?.programLink ? '此网页已关联外部源码。' : '此网页有独立原件。'}在工具栏「…」→「工程原件与关联」中查看和管理。</p>}
    <ComponentSourceEditor scope="definition" instance={instance} implementation={definition?.implementation}
      bridge={bridge} documentId={documentId} report={report} />
  </section>
}
