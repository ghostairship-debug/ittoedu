import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { WorkspaceFilesAPI } from '../../../shared/workbench/workspaceFiles'
import type { WorkspaceVersionSources } from '../../../shared/workbench/workspaceVersions'

const stateLabel = {
  same: '来源版本一致',
  different: '来源版本不同',
  missing: '本版缺少来源或依赖',
  pinned: '固定版本',
  unknown: '无法判断来源版本',
}
const modeLabel = { live: '实时跟随', manual: '手动刷新', pinned: '不随来源更新' }

export function WorkspaceVersionSourcesPanel({ workspaceId, files, commit }: {
  workspaceId: string
  files: WorkspaceFilesAPI
  commit: string
}) {
  const [expanded, setExpanded] = useState(false)
  const [report, setReport] = useState<WorkspaceVersionSources | Error | 'pending'>()
  const toggle = () => {
    setExpanded(!expanded)
    if (expanded || (report && !(report instanceof Error))) return
    setReport('pending')
    void files({ type: 'workspace-versions', workspaceId, request: { action: 'sources', commit } })
      .then(setReport)
      .catch(reason => setReport(reason instanceof Error ? reason : new Error(String(reason))))
  }
  const Chevron = expanded ? ChevronDown : ChevronRight
  return <section className="workspace-version-sources" aria-label="版本内来源">
    <header>
      <button type="button" onClick={toggle} aria-expanded={expanded}>
        <Chevron size={15} aria-hidden="true" />核对版本内来源
      </button>
      <p>仅核对本版已采用的来源与一并保存的原件。</p>
    </header>
    {expanded && report && <div aria-live="polite">
      {report === 'pending' ? <p>正在核对本版来源…</p>
        : report instanceof Error ? <p role="alert">无法核对本版来源。{report.message}</p>
        : <>
          {!report.relations.length && !report.skipped.length && <p>本版未发现关联来源。</p>}
          {!!report.skipped.length && <p role="alert">未能读取以下文件的关联信息。{report.skipped.join('、')}</p>}
          {report.relations.map((item, index) => <article key={index}>
            <strong data-state={item.state}>{stateLabel[item.state]}{item.commit && ' ' + item.commit.slice(0, 8)}</strong>
            <small> · {modeLabel[item.mode]}</small>
            {item.locallyEdited && <strong data-state="edited"> · {/\.glx$/i.test(item.destination) ? '工程' : '文档'}内另有手动修改</strong>}
            <div><span>{item.destination}</span> 引用 <span>{item.source}</span></div>
            {!!item.locations.length && <p>{item.locations.join('、')}</p>}
            {!!item.missing?.length && <p>未收录 {item.missing.join('、')}</p>}
          </article>)}
        </>}
    </div>}
  </section>
}
