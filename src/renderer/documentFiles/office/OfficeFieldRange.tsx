import { useState } from 'react'
import { Grid2x2 } from 'lucide-react'
import type { OfficeRangeCell } from '../../../shared/workbench/officeFields'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'
import { officeFocus } from '../../workbench/officeFocus'
import { position } from '../../../shared/workbench/xlsxCoordinates'

/** The workbook selection is a shortcut only. Preview and adoption both read the saved workbook. */
export function OfficeRangeShortcut({ paths, choose, single }: {
  paths?: string[]
  single?: boolean
  choose(path: string, sheet: string, range: string): void
}) {
  const { directory } = useWorkspaceMediaSource()
  if (!directory || !paths?.length) return null
  const root = directory.replace(/[\\/]$/, '') + '/'
  const options = officeFocus.capture().flatMap(file => {
    const { sheet, range, ranges } = file.focus ?? {}
    if (!sheet || !range || ranges?.length || single && !position(range)) return []
    const path = paths.find(item => sameWorkspacePath(file.path, root + item))
    return path ? [{ path, sheet, range }] : []
  })
  if (!options.length) return null
  return <div className="office-field-range__shortcuts">
    {options.map(({ path, sheet, range }) => <button type="button" key={path} onClick={() => choose(path, sheet, range)}>
      <Grid2x2 size={14} />使用选区 {path} · {sheet}!{range}
    </button>)}
  </div>
}

export function OfficeRangePreview({ cells, count }: { cells: OfficeRangeCell[]; count: number }) {
  const [limit, setLimit] = useState(100)
  return <section className="office-field-range" aria-label="区域关联预览">
    <p role="status">可关联 {count} 格，跳过 {cells.length - count} 格。{count > 0 && '每格可单独管理，整次操作可一次撤销。'}</p>
    <div className="office-field-range__rows">
      <table>
        <thead><tr><th>Excel</th><th>目标位置</th><th>原文字</th><th>更新后或跳过原因</th></tr></thead>
        <tbody>{cells.slice(0, limit).map(item => <tr key={item.cell}>
          <th scope="row">{item.cell}</th>
          <td>第 {item.row + 1} 行第 {item.column + 1} 列</td>
          <td>{item.before || '（空白）'}</td>
          <td>{item.reason ? <span>跳过 · {item.reason}</span> : <mark>{item.value || '（空白）'}</mark>}</td>
        </tr>)}</tbody>
      </table>
      {cells.length > limit && <button type="button" onClick={() => setLimit(last => last + 100)}>查看更多</button>}
    </div>
  </section>
}
