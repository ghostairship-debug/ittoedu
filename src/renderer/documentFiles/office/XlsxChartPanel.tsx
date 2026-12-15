import { useMemo, type ReactNode } from 'react'
import { buildNativeChartSvg } from '../../../shared/nativeChartSvg'
import type { XlsxChartInspection } from '../../../shared/workbench/xlsxCharts'
import { xlsxNumberDisplay } from '../../../shared/workbench/xlsxNumberDisplay'
import './xlsxChartPanel.css'

const chartNames = { bar: '柱状图', line: '折线图', area: '面积图', pie: '饼图', donut: '圆环图' }
function Chart({ chart }: { chart: XlsxChartInspection }) {
  const content = chart.status === 'ready' ? chart.content : undefined
  // Rebuild only from the current inspection. No separate data cache or chart owner.
  const { valueAxisFormat, pointLabels } = chart
  const svg = useMemo(() => content ? buildNativeChartSvg(content, 660, 410, chart.id, {
    formatTick: valueAxisFormat ? value => xlsxNumberDisplay(value, valueAxisFormat, true) ?? String(value) : undefined,
    pointLabels,
  }) : '', [content, chart.id, valueAxisFormat, pointLabels])
  const type = content?.chartType === 'bar' && content.style.barDirection === 'horizontal' ? '条形图' : content ? chartNames[content.chartType] : '暂不支持的图表'
  const sources = [...new Set(chart.sources.filter(source => source.origin === 'worksheet').map(source => `${source.sheet}!${source.range}`))]
  const fixedData = [...new Set(chart.sources.filter(source => source.origin === 'literal' && (source.role === 'values' || source.role === 'categories')).map(source => source.role === 'values' ? '数值' : '分类'))]
  return <article className="office-xlsx-chart" data-chart-id={chart.id} data-chart-part={chart.chartPart} data-chart-status={chart.status} aria-label={chart.name}>
    <header><h3>{chart.name}</h3><span>{type}</span></header>
    {content ? <>
      <div className="office-xlsx-chart__picture" role="img" aria-label={`${content.title || chart.name}，${type}，${content.categories.length} 个分类，${content.series.length} 个系列`} dangerouslySetInnerHTML={{ __html: svg }} />
      <div className="office-xlsx-chart__table"><table aria-label={`${chart.name} 数据`}>
        <caption>{content.title || chart.name} · 当前数据</caption>
        <thead><tr><th scope="col">分类</th>{content.series.map(series => <th scope="col" key={series.id}>{series.name}</th>)}</tr></thead>
        <tbody>{content.categories.map(category => <tr key={category.id}><th scope="row">{category.label}</th>{content.series.map(series => {
          const point = series.points.find(item => item.categoryId === category.id)
          const display = point && pointLabels?.[point.id]
          return <td key={series.id} data-chart-category={category.label} data-chart-series={series.name}
            title={display !== undefined ? String(point?.value) : undefined}>{display ?? point?.value}</td>
        })}</tr>)}</tbody>
      </table></div>
    </> : <p className="office-xlsx-chart__unsupported" role="status">{chart.message ?? '此图表暂不能可靠显示。'} 原件图表已保留。</p>}
    {chart.warnings.map(warning => <p key={warning} className="office-xlsx-chart__notice">{warning}</p>)}
    <p className="office-xlsx-chart__source">{sources.length ? `数据来源：${sources.join('、')}${fixedData.length ? `；${fixedData.join('、')}来自图表内固定数据。` : ''}` : content ? '数据来源：原件图表内的固定数据。' : '尚未取得完整可用的数据来源。'}</p>
    <details className="office-xlsx-chart__identity"><summary>图表来源</summary><p>{chart.sheet}{chart.anchor ? ` · 原位置 ${chart.anchor.fromCell}${chart.anchor.toCell ? ' 至 ' + chart.anchor.toCell : ''}` : ''}</p>
      {chart.chartPart && <code>{chart.chartPart}</code>}
      {chart.sources.filter(source => source.formula).map((source, index) => <code key={index}>{source.role === 'values' ? '数值' : source.role === 'categories' ? '分类' : source.role === 'title' ? '标题' : '系列'}：{source.formula}</code>)}
    </details>
  </article>
}

export function XlsxChartPanel({ sheetName, charts, pendingInput, onClose, children }: { children?: ReactNode; sheetName: string; charts: XlsxChartInspection[]; pendingInput: boolean; onClose(): void }) {
  return <aside className="office-xlsx-charts" aria-label={`${sheetName} 工作表图表`}>
    <header className="office-xlsx-charts__header"><h2>工作表图表 <span>{charts.length}</span></h2><button type="button" aria-label="关闭工作表图表" title="关闭工作表图表" onClick={onClose}>×</button></header>
    <p className="office-xlsx-charts__hint">显示当前已确认的数据，修改源单元格后按 Enter 更新。使用统一图表布局；原件位置、尺寸与高级样式保持不变。</p>
    {pendingInput && <p className="office-xlsx-chart__notice" role="status">有尚未确认的输入，图表仍显示已确认的数据。</p>}
    {children}
    {charts.length ? charts.map(chart => <Chart key={chart.id} chart={chart} />) : <p className="office-xlsx-charts__empty">当前工作表没有可读取的原生图表。</p>}
  </aside>
}
