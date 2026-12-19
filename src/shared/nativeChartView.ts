import type {
  NativeChartCategory,
  NativeChartContent,
  NativeChartPoint,
  NativeChartSeries,
} from './contracts/native-v1/types'

export interface NativeChartPlotArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface NativeChartBarItem {
  readonly categoryId: string
  readonly seriesId: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly value: number
  readonly color: string
}

export interface NativeChartPointCoordinate {
  readonly id: string
  readonly categoryId: string
  readonly seriesId: string
  readonly x: number
  readonly y: number
  readonly value: number
}

export interface NativeChartCartesianSeriesView {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly bars?: readonly NativeChartBarItem[]
  readonly points: readonly NativeChartPointCoordinate[]
  readonly linePathD?: string
  readonly areaPathD?: string
}

export interface NativeChartCircularSliceView {
  readonly categoryId: string
  readonly label: string
  readonly value: number | null
  readonly percentage: number
  readonly startAngle: number
  readonly endAngle: number
  readonly color: string
  readonly pathD: string
  readonly labelX: number
  readonly labelY: number
}

export interface NativeChartGridLineView {
  readonly x: number
  readonly y: number
  readonly value: number
  readonly label?: string
}

export interface NativeChartLegendItem {
  readonly id: string
  readonly label: string
  readonly color: string
}

export interface NativeChartLegendView {
  readonly position: 'top' | 'right' | 'bottom' | 'left'
  readonly items: readonly NativeChartLegendItem[]
}

export interface NativeChartView {
  readonly chartType: 'bar' | 'line' | 'area' | 'pie' | 'donut'
  readonly width: number
  readonly height: number
  readonly title: string
  readonly plotArea: NativeChartPlotArea
  readonly legend?: NativeChartLegendView
  readonly accessibleDescription: string

  // Cartesian specific
  readonly horizontal?: boolean
  readonly categories?: readonly { readonly id: string; readonly label: string; readonly x: number; readonly width: number; readonly y: number; readonly height: number }[]
  readonly cartesianSeries?: readonly NativeChartCartesianSeriesView[]
  readonly gridLines?: readonly NativeChartGridLineView[]
  readonly valueMin?: number
  readonly valueMax?: number

  // Circular specific
  readonly circularSlices?: readonly NativeChartCircularSliceView[]
  readonly center?: { readonly x: number; readonly y: number }
  readonly outerRadius?: number
  readonly innerRadius?: number
}

/** Display text only. Geometry always uses the original numeric values. */
export interface NativeChartLabels {
  readonly formatTick?: (value: number) => string
  readonly pointLabels?: Readonly<Record<string, string>>
  readonly reference?: { value: number; color: string }
  readonly categoryColors?: Readonly<Record<string, string>>
  readonly identifyPoints?: boolean
}

export interface BuildNativeChartViewOptions extends NativeChartLabels {
  readonly width?: number
  readonly height?: number
}

type DeepReadonlyChart<T> = T extends readonly (infer Item)[]
  ? readonly DeepReadonlyChart<Item>[]
  : T extends object
    ? { readonly [Key in keyof T]: DeepReadonlyChart<T[Key]> }
    : T

/** Accepts both authoring (mutable) and Published (frozen) chart content. */
export type NativeChartViewContent = DeepReadonlyChart<NativeChartContent>

/** The same layout engine runs in the workbench and standalone trial pages. */
export function createNativeChartLayout() {
  /** Existing chart font size is the title size; labels and legends keep a consistent visual hierarchy. */
  function nativeChartFontSizes(fontSize: number) {
    return { label: fontSize * 0.75, legend: fontSize * 0.7 }
  }

  const DEFAULT_SERIES_COLORS = [
    '#2563eb', // blue
    '#10b981', // green
    '#f59e0b', // amber
    '#ef4444', // red
    '#8b5cf6', // purple
    '#ec4899', // pink
    '#06b6d4', // cyan
    '#84cc16', // lime
  ]

  /**
   * Generates an accessible, human-readable summary of the chart.
   */
  function describeNativeChart(chart: NativeChartViewContent, pointLabels?: NativeChartLabels['pointLabels']): string {
    const typeNames: Record<NativeChartContent['chartType'], string> = {
      bar: chart.chartType === 'bar' && chart.style.barDirection === 'horizontal' ? '横向条形图' : '柱状图',
      line: '折线图',
      area: '面积图',
      pie: '饼图',
      donut: '环形图',
    }

    const titlePrefix = chart.title ? `“${chart.title}”（${typeNames[chart.chartType]}）` : `${typeNames[chart.chartType]}`
    const catNames = chart.categories.map((c) => c.label).join('、')

    if (chart.chartType === 'pie' || chart.chartType === 'donut') {
      const singleSeries = chart.series[0]
      if (!singleSeries) return `${titlePrefix}，暂无数据。`
      const pointsSummary = chart.categories
        .map(cat => {
          const pt = singleSeries.points.find(p => p.categoryId === cat.id)
          return `${cat.label}：${pt?.value == null ? '缺值' : pointLabels?.[pt.id] ?? pt.value}`
        })
        .join('；')
      return `${titlePrefix}，包含分类：${catNames}。数据项：${pointsSummary}。`
    }

    const seriesSummary = chart.series
      .map((s) => {
        const vals = chart.categories
          .map(cat => {
            const pt = s.points.find(p => p.categoryId === cat.id)
            return `${cat.label} ${pt?.value == null ? '缺值' : pointLabels?.[pt.id] ?? pt.value}`
          })
          .join('，')
        return `系列“${s.name}”（${vals}）`
      })
      .join('；')

    return `${titlePrefix}，包含分类：${catNames}，共 ${chart.series.length} 个系列。${seriesSummary}。`
  }

  /**
   * Builds a deterministic, pure layout view model for any Native Chart.
   */
  function buildNativeChartView(
    chart: NativeChartViewContent,
    options: BuildNativeChartViewOptions = {},
  ): NativeChartView {
    const width = options.width !== undefined && options.width > 0 ? options.width : 600
    const height = options.height !== undefined && options.height > 0 ? options.height : 400

    const accessibleDescription = describeNativeChart(chart, options.pointLabels)
    const fonts = nativeChartFontSizes(chart.style.fontSize)
    const horizontal = chart.chartType === 'bar' && chart.style.barDirection === 'horizontal'
    let minVal = 0, maxVal = 1
    if (chart.chartType === 'bar' || chart.chartType === 'line' || chart.chartType === 'area') {
      let values = chart.series.flatMap(series => series.points.map(point => point.value)).filter((v): v is number => Number.isFinite(v))
      if (!values.length) values = [0, 10]
      minVal = chart.style.valueMin !== undefined ? chart.style.valueMin : Math.min(0, ...values)
      maxVal = chart.style.valueMax !== undefined ? chart.style.valueMax : Math.max(1, ...values)
      if (minVal >= maxVal) maxVal = minVal + 1
    }
    const tickLabels = Array.from({ length: 5 }, (_, index) => {
      const value = minVal + (maxVal - minVal) * index / 4
      return options.formatTick?.(value) ?? String(Math.round(value * 100) / 100)
    })
    const valueLabelWidths = tickLabels.map(label => label.length * fonts.label * 0.65)
    const valueLabelWidth = Math.max(...valueLabelWidths)
    const valueAxis = 'showValueAxis' in chart.style && chart.style.showValueAxis
    const legendColumnWidth = Math.max(80, fonts.legend * 6 + 18)

    // Layout margins
    const titleHeight = chart.title ? Math.max(32, chart.style.fontSize + 12) : 12
    const legendSpace = chart.style.showLegend ? Math.max(28, fonts.legend + 14) : 0
    const legendPos = chart.style.legendPosition ?? 'top'

    let plotX = !horizontal && valueAxis ? Math.max(50, valueLabelWidth + 12) : 50
    let plotY = titleHeight
    let plotW = width - plotX - (horizontal && valueAxis ? Math.max(20, valueLabelWidth / 2 + 6) : 20)
    let plotH = height - titleHeight - Math.max(40, fonts.label * 2 + 10)
    if (chart.chartType === 'bar' && chart.style.barDirection === 'horizontal' && chart.style.showCategoryAxis) {
      const labelWidth = Math.min(width * 0.3, Math.max(50, ...chart.categories.map(category => category.label.length * fonts.label + 16)))
      plotW -= labelWidth - plotX
      plotX = labelWidth
    }

    if (chart.style.showLegend) {
      if (legendPos === 'top') {
        plotY += legendSpace
        plotH -= legendSpace
      } else if (legendPos === 'bottom') {
        plotH -= legendSpace
      } else if (legendPos === 'left') {
        plotX += legendColumnWidth
        plotW -= legendColumnWidth
      } else if (legendPos === 'right') {
        plotW -= legendColumnWidth
      }
    }

    plotW = Math.max(10, plotW)
    plotH = Math.max(10, plotH)
    const plotArea: NativeChartPlotArea = { x: plotX, y: plotY, width: plotW, height: plotH }

    // Legend view
    let legend: NativeChartLegendView | undefined
    if (chart.style.showLegend) {
      if (chart.chartType === 'pie' || chart.chartType === 'donut') {
        legend = {
          position: legendPos,
          items: chart.categories.map((cat, idx) => ({
            id: cat.id,
            label: cat.label,
            color: DEFAULT_SERIES_COLORS[idx % DEFAULT_SERIES_COLORS.length]!,
          })),
        }
      } else {
        legend = {
          position: legendPos,
          items: chart.series.map((s, idx) => ({
            id: s.id,
            label: s.name,
            color: s.color || DEFAULT_SERIES_COLORS[idx % DEFAULT_SERIES_COLORS.length]!,
          })),
        }
      }
    }

    // Circular Chart (pie / donut)
    if (chart.chartType === 'pie' || chart.chartType === 'donut') {
      const centerX = plotX + plotW / 2
      const centerY = plotY + plotH / 2
      const outerRadius = Math.max(10, Math.min(plotW, plotH) / 2 - 10)
      const holeSizePercent = chart.chartType === 'donut' ? (chart.style.holeSize ?? 50) : 0
      const innerRadius = (outerRadius * holeSizePercent) / 100

      const singleSeries = chart.series[0]
      const values = chart.categories.map(cat => {
        const pt = singleSeries?.points.find(p => p.categoryId === cat.id)
        return pt?.value == null ? null : Math.max(0, pt.value)
      })
      const total = values.reduce<number>((sum, v) => v == null ? sum : sum + v, 0)

      let currentAngle = -Math.PI / 2 // Start at top 12 o'clock
      const circularSlices: NativeChartCircularSliceView[] = chart.categories.map((cat, idx) => {
        const val = values[idx]
        const fraction = val == null ? 0 : total > 0 ? val / total : 1 / chart.categories.length
        const sliceAngle = fraction * 2 * Math.PI
        const startAngle = currentAngle
        const endAngle = currentAngle + sliceAngle
        currentAngle = endAngle

        const color = DEFAULT_SERIES_COLORS[idx % DEFAULT_SERIES_COLORS.length]!

        // Construct SVG arc path
        const x1 = centerX + outerRadius * Math.cos(startAngle)
        const y1 = centerY + outerRadius * Math.sin(startAngle)
        const x2 = centerX + outerRadius * Math.cos(endAngle)
        const y2 = centerY + outerRadius * Math.sin(endAngle)
        const largeArc = sliceAngle > Math.PI ? 1 : 0

        let pathD: string
        if (sliceAngle <= 0) {
          pathD = ''
        } else if (sliceAngle >= Math.PI * 2 - 1e-9) {
          // SVG arcs with identical endpoints do not draw a complete circle.
          const circle = (radius: number, sweep: 0 | 1) =>
            `M ${centerX} ${centerY - radius} A ${radius} ${radius} 0 1 ${sweep} ${centerX} ${centerY + radius} A ${radius} ${radius} 0 1 ${sweep} ${centerX} ${centerY - radius} Z`
          pathD = circle(outerRadius, 1) + (innerRadius > 0 ? ` ${circle(innerRadius, 0)}` : '')
        } else if (innerRadius > 0) {
          const ix1 = centerX + innerRadius * Math.cos(endAngle)
          const iy1 = centerY + innerRadius * Math.sin(endAngle)
          const ix2 = centerX + innerRadius * Math.cos(startAngle)
          const iy2 = centerY + innerRadius * Math.sin(startAngle)
          pathD = `M ${x1} ${y1} A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix2} ${iy2} Z`
        } else {
          pathD = `M ${centerX} ${centerY} L ${x1} ${y1} A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${x2} ${y2} Z`
        }

        // Label coordinate (mid-angle)
        const midAngle = startAngle + sliceAngle / 2
        const labelRadius = innerRadius > 0 ? (innerRadius + outerRadius) / 2 : outerRadius * 0.65
        const labelX = centerX + labelRadius * Math.cos(midAngle)
        const labelY = centerY + labelRadius * Math.sin(midAngle)

        return {
          categoryId: cat.id,
          label: cat.label,
          value: val,
          percentage: Math.round(fraction * 1000) / 10,
          startAngle,
          endAngle,
          color,
          pathD,
          labelX,
          labelY,
        }
      })

      return {
        chartType: chart.chartType,
        width,
        height,
        title: chart.title,
        plotArea,
        legend,
        accessibleDescription,
        center: { x: centerX, y: centerY },
        outerRadius,
        innerRadius,
        circularSlices,
      }
    }

    // Cartesian Chart (bar, line, area)
    const valRange = maxVal - minVal

    // Keep the existing ticks when their labels fit. Compact plots use a subset
    // of those same values; neither the data domain nor point/bar geometry changes.
    const gridLines: NativeChartGridLineView[] = []
    const tickIndices = !valueAxis ? [0, 1, 2, 3, 4] : [[0, 1, 2, 3, 4], [0, 2, 4], [0, 4]].find(indices => {
      const spacing = horizontal ? Math.max(...indices.map(index => valueLabelWidths[index]!)) + fonts.label : fonts.label * 1.5
      return (horizontal ? plotW : plotH) / (indices.length - 1) >= spacing
    }) ?? [0]
    for (const i of tickIndices) {
      const val = minVal + (valRange * i) / 4
      const y = plotY + plotH - (plotH * (val - minVal)) / valRange
      gridLines.push({ x: plotX + plotW * i / 4, y, value: Math.round(val * 100) / 100,
        ...(options.formatTick ? { label: tickLabels[i] } : {}) })
    }

    // Category slots
    const catCount = Math.max(1, chart.categories.length)
    const catWidth = (horizontal ? plotH : plotW) / catCount
    const categorySlots = chart.categories.map((cat, idx) => ({
      id: cat.id,
      label: cat.label,
      x: horizontal ? plotX : plotX + idx * catWidth,
      width: horizontal ? plotW : catWidth,
      y: horizontal ? plotY + idx * catWidth : plotY,
      height: horizontal ? catWidth : plotH,
    }))

    const seriesCount = Math.max(1, chart.series.length)
    const barPadding = catWidth * 0.15
    const availableBarWidth = catWidth - barPadding * 2
    const singleBarWidth = chart.chartType === 'bar' ? availableBarWidth / seriesCount : 0

    const cartesianSeries: NativeChartCartesianSeriesView[] = chart.series.map((s, seriesIdx) => {
      const sColor = s.color || DEFAULT_SERIES_COLORS[seriesIdx % DEFAULT_SERIES_COLORS.length]!
      const points: NativeChartPointCoordinate[] = []
      const bars: NativeChartBarItem[] = []
      const segments: NativeChartPointCoordinate[][] = []
      let segment: NativeChartPointCoordinate[] | undefined

      for (let cIdx = 0; cIdx < chart.categories.length; cIdx++) {
        const cat = chart.categories[cIdx]!
        const pt = s.points.find(p => p.categoryId === cat.id)
        if (pt?.value == null) { segment = undefined; continue }
        const val = pt.value
        const normY = plotY + plotH - (plotH * (val - minVal)) / valRange

        // Center of category column
        const centerX = plotX + cIdx * catWidth + catWidth / 2
        points.push({
          id: pt.id,
          categoryId: cat.id,
          seriesId: s.id,
          x: horizontal ? plotX + plotW * (val - minVal) / valRange : centerX,
          y: horizontal ? plotY + cIdx * catWidth + catWidth / 2 : normY,
          value: val,
        })

        if (chart.chartType !== 'bar') {
          if (!segment) { segment = []; segments.push(segment) }
          segment.push(points[points.length - 1]!)
        } else {
          const barX = plotX + cIdx * catWidth + barPadding + seriesIdx * singleBarWidth
          const clampY = (y: number) => Math.max(plotY, Math.min(plotY + plotH, y))
          const zeroY = clampY(plotY + plotH - (plotH * (0 - minVal)) / valRange)
          const valueY = clampY(normY)
          const topY = Math.min(zeroY, valueY)
          const barHeight = Math.abs(valueY - zeroY)
          const clampX = (x: number) => Math.max(plotX, Math.min(plotX + plotW, x))
          const zeroX = clampX(plotX + plotW * (0 - minVal) / valRange)
          const valueX = clampX(plotX + plotW * (val - minVal) / valRange)
          bars.push({
            categoryId: cat.id,
            seriesId: s.id,
            x: horizontal ? Math.min(zeroX, valueX) : barX,
            y: horizontal ? plotY + cIdx * catWidth + barPadding + seriesIdx * singleBarWidth : topY,
            width: horizontal ? Math.abs(valueX - zeroX) : Math.max(2, singleBarWidth - 2),
            height: horizontal ? Math.max(2, singleBarWidth - 2) : barHeight,
            value: val,
            color: options.categoryColors?.[cat.id] ?? sColor,
          })
        }
      }

      let linePathD: string | undefined
      let areaPathD: string | undefined

      if (chart.chartType !== 'bar' && points.length > 0) {
        const paths = segments.map(run => run.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' '))
        linePathD = paths.join(' ')

        if (chart.chartType === 'area') {
          const baselineY = Math.max(plotY, Math.min(plotY + plotH,
            plotY + plotH - (plotH * (0 - minVal)) / valRange))
          areaPathD = segments.map((run, i) =>
            `${paths[i]} L ${run[run.length - 1]!.x} ${baselineY} L ${run[0]!.x} ${baselineY} Z`).join(' ')
        }
      }

      return {
        id: s.id,
        name: s.name,
        color: sColor,
        bars: chart.chartType === 'bar' ? bars : undefined,
        points,
        linePathD,
        areaPathD,
      }
    })

    return {
      chartType: chart.chartType,
      width,
      height,
      title: chart.title,
      plotArea,
      legend,
      accessibleDescription,
      categories: categorySlots,
      horizontal,
      cartesianSeries,
      gridLines,
      valueMin: minVal,
      valueMax: maxVal,
    }
  }
  return { buildNativeChartView, describeNativeChart, nativeChartFontSizes }
}

export const { buildNativeChartView, describeNativeChart, nativeChartFontSizes } = createNativeChartLayout()
